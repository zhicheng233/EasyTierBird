import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { chromium } from 'playwright';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const webBinary = join(repo, 'target/debug/easytier-web');
const coreBinary = join(repo, 'target/debug/easytier-core');
const cliBinary = join(repo, 'target/debug/easytier-cli');
const username = 'central-e2e';
const password = 'e2e-password';
const machineId = '00000000-0000-0000-0000-000000000002';
// Argon2id of the MD5 digest sent by the frontend for the test password.
const passwordHash = '$argon2id$v=19$m=4096,t=3,p=1$ZWFzeXRpZXItZTJlLXNhbHQ$FHbDjVElaTXuArgEEQrQrO4AdsnqNOcXGA5PFY8cG/s';

function docker(...args) {
    const result = spawnSync('docker', ['exec', 'rust', ...args], { encoding: 'utf8' });
    if (result.status !== 0) throw new Error(result.stderr || result.stdout);
    return result.stdout.trim();
}

function buildCoreForDocker() {
    docker('sh', '-c', 'cd "$1" && cargo build -p easytier --bins && chown -R "$2:$3" target',
        'e2e-build', repo, String(process.getuid()), String(process.getgid()));
}

function freePort() {
    return new Promise((resolvePort, reject) => {
        const server = createServer();
        server.once('error', reject);
        server.listen(0, '0.0.0.0', () => {
            const port = server.address().port;
            server.close(() => resolvePort(port));
        });
    });
}

async function waitFor(check, label, timeout = 30000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const result = await check().catch(() => null);
        if (result) return result;
        await delay(250);
    }
    throw new Error(`Timed out waiting for ${label}`);
}

function startWeb(database, apiPort, configPort, gatewayHost, gatewayPort = configPort, relayData = false) {
    const child = spawn(webBinary, [
        '--db', database,
        '--api-server-addr', '127.0.0.1',
        '--api-server-port', String(apiPort),
        '--config-server-protocol', 'tcp',
        '--config-server-port', String(configPort),
        '--config-server-host', `tcp://${gatewayHost}:${gatewayPort}`,
        '--session-cookie-secure=false',
        '--gateway-peer-url', `tcp://${gatewayHost}:${gatewayPort}`,
        ...(relayData ? ['--gateway-relay-data'] : []),
        '--console-log-level', 'error',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) {
        stream.on('data', chunk => { output = (output + chunk).slice(-12000); });
    }
    return { child, logs: () => output };
}

async function stopWeb(web) {
    web.child.kill('SIGINT');
    if (web.child.exitCode === null) {
        await Promise.race([new Promise(resolveExit => web.child.once('exit', resolveExit)), delay(3000)]);
    }
}

function startCore(coreConfig, enrollmentUrl) {
    const child = spawn('docker', ['exec', 'rust', 'sh', '-c', `
        echo $$ > ${coreConfig}/core.pid
        exec ${coreBinary} \
            --config-server '${enrollmentUrl}' \
            --machine-id ${machineId} --config-dir ${coreConfig} --state-dir ${coreConfig} \
            --no-listener --hostname e2e-device --console-log-level error
    `], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) {
        stream.on('data', chunk => { output = (output + chunk).slice(-12000); });
    }
    return { child, logs: () => output };
}

function startCredentialCore(coreConfig, networkName, credential, peerUrl, hostname, rpcPort) {
    const child = spawn('docker', ['exec', 'rust', 'sh', '-c', `
        echo $$ > "$1/core.pid"
        exec "$2" --network-name "$3" --secure-mode --credential "$4" \
            -p "$5" --no-listener --no-tun --hostname "$6" \
            --rpc-portal "127.0.0.1:$7" --console-log-level error
    `, 'credential-core', coreConfig, coreBinary, networkName, credential, peerUrl, hostname, String(rpcPort)],
    { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) {
        stream.on('data', chunk => { output = (output + chunk).slice(-12000); });
    }
    return { child, logs: () => output };
}

function credentialPeers(rpcPort) {
    return JSON.parse(docker(cliBinary, '--rpc-portal', `127.0.0.1:${rpcPort}`, '--output', 'json', 'peer'));
}

async function stopCore(core, coreConfig) {
    if (!core || core.stopped) return;
    const pid = await readFile(join(coreConfig, 'core.pid'), 'utf8').catch(() => null);
    if (pid) {
        try { docker('kill', '-INT', pid.trim()); } catch { /* Core already exited. */ }
    }
    if (core.child.exitCode === null) {
        await Promise.race([new Promise(resolveExit => core.child.once('exit', resolveExit)), delay(3000)]);
        if (core.child.exitCode === null) core.child.kill('SIGTERM');
    }
    core.stopped = true;
}

function seedUser(database) {
    const db = new DatabaseSync(database);
    try {
        const user = db.prepare('INSERT INTO users(username, password) VALUES (?, ?)')
            .run(username, passwordHash);
        const group = db.prepare("SELECT id FROM groups WHERE name = 'users'").get();
        db.prepare('INSERT INTO users_groups(user_id, group_id) VALUES (?, ?)')
            .run(user.lastInsertRowid, group.id);
    } finally {
        db.close();
    }
}

async function login(page) {
    await page.goto('/');
    await page.locator('#username').fill(username);
    await page.locator('#password input').fill(password);
    await page.getByRole('button', { name: 'Login', exact: true }).click();
    await page.locator('.console-page').waitFor();
}

async function api(context, path) {
    const response = await context.request.get(`/api/v1${path}`);
    assert.equal(response.status(), 200, `${path}: ${await response.text()}`);
    return response.json();
}

function protoUuid(uuid) {
    const hex = uuid.replaceAll('-', '');
    return Object.fromEntries([0, 1, 2, 3].map(index =>
        [`part${index + 1}`, parseInt(hex.slice(index * 8, index * 8 + 8), 16)]));
}
function sameMachineId(value, id) {
    if (typeof value === 'string') return value === id;
    if (!value || typeof value !== 'object') return false;
    const expected = protoUuid(id);
    return value.part1 === expected.part1 && value.part2 === expected.part2
        && value.part3 === expected.part3 && value.part4 === expected.part4;
}

async function nodeRpc(context, networkId, method, deviceId = machineId, service = 'api.instance.PeerManageRpcService') {
    const response = await context.request.post(`/api/v1/machines/${deviceId}/proxy-rpc`, {
        data: {
            service_name: service,
            method_name: method,
            payload: { instance: { id: protoUuid(networkId) } },
        },
    });
    assert.equal(response.status(), 200, await response.text());
    return response.json();
}

test('browser, Web API, database and Core agree on central network lifecycle', { timeout: 300000 }, async () => {
    buildCoreForDocker();
    const temp = await mkdtemp(join(repo, '.central-e2e-'));
    const database = join(temp, 'web.db');
    const coreConfig = join(temp, 'core');
    const credentialConfigs = [join(temp, 'credential-one'), join(temp, 'credential-two')];
    await mkdir(coreConfig);
    for (const config of credentialConfigs) await mkdir(config);
    const apiPort = await freePort();
    const configPort = await freePort();
    const credentialRpcPorts = [await freePort(), await freePort()];
    const gatewayHostname = (await readFile('/etc/hostname', 'utf8')).trim() || 'easytier-web-gateway';
    const base = `http://127.0.0.1:${apiPort}`;
    const route = docker('sh', '-c', 'ip route');
    const gatewayHost = route.match(/default via ([\d.]+)/)?.[1];
    assert.ok(gatewayHost, `Docker bridge gateway missing: ${route}`);
    docker(coreBinary, '--version');
    docker(cliBinary, '--version');
    let web = startWeb(database, apiPort, configPort, gatewayHost);
    let core;
    const credentialCores = [];
    let browser;
    try {
        await waitFor(async () => (await fetch(`${base}/api_meta.js`)).ok, 'Web server');
        seedUser(database);
        browser = await chromium.launch({ headless: true });
        const context = await browser.newContext({ baseURL: base });
        await context.addInitScript(() => localStorage.setItem('lang', 'en'));
        const page = await context.newPage();
        await login(page);

        const keyResponse = await context.request.post('/api/v1/enrollment-keys', {
            data: { expires_in_seconds: 600, max_uses: 1, default_groups: [] },
        });
        assert.equal(keyResponse.status(), 200, await keyResponse.text());
        const { command } = await keyResponse.json();
        const enrollmentUrl = command.match(/-w '(tcp:\/\/[a-z0-9.:-]+\/ets_[A-Za-z0-9_-]+)'$/i)?.[1];
        assert.ok(enrollmentUrl, 'Setup key response has no valid enrollment command');
        core = startCore(coreConfig, enrollmentUrl);
        await waitFor(async () => (await api(context, '/devices')).devices.some(
            device => device.machine_id === machineId && device.status === 'pending'), 'pending enrollment');
        assert.equal((await api(context, '/machines')).machines.some(machine => machine.online && sameMachineId(machine.info?.machine_id, machineId)), false);
        await waitFor(async () => {
            const response = await context.request.post(`/api/v1/devices/${machineId}/approve`, { data: { groups: [] } });
            assert.ok([200, 409].includes(response.status()), await response.text());
            return response.ok();
        }, 'confirmed enrollment approval');
        await waitFor(async () => {
            const { machines } = await api(context, '/machines');
            return machines.some(machine => machine.info.hostname === 'e2e-device');
        }, 'Core enrollment');
        await page.goto('/#/h/networks');
        await page.getByRole('button', { name: 'Create Network', exact: true }).click();
        await page.locator('#network-display-name').fill('E2E Network');
        await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
        await page.waitForURL(/\/networks\/[0-9a-f-]{36}$/);
        const networkId = page.url().split('/').at(-1);

        await page.getByRole('button', { name: 'Add Devices' }).click();
        const dialog = page.getByRole('dialog', { name: 'Add Devices' });
        await dialog.getByText('e2e-device').waitFor();
        await dialog.getByRole('row', { name: /e2e-device/ }).getByRole('checkbox').check();
        await dialog.getByRole('button', { name: 'Confirm' }).click();
        await waitFor(async () => {
            const { members } = await api(context, `/networks/${networkId}/members`);
            return members.find(member => member.device_id === machineId && member.running);
        }, 'managed Core instance', 45000);
        await waitFor(async () => {
            return (await nodeRpc(context, networkId, 'list_peer')).peer_infos?.length > 0;
        }, 'Core peer connection', 15000);
        await waitFor(async () => {
            const routes = (await nodeRpc(context, networkId, 'list_route')).routes ?? [];
            return routes.length > 0;
        }, 'Core route through the Gateway', 15000);

        const network = await api(context, `/networks/${networkId}`);
        assert.equal(network.secure_mode, true);
        const issued = await context.request.post(`/api/v1/networks/${networkId}/credentials`, {
            data: { ttl_seconds: 3600, reusable: true, credential_id: 'e2e-shared' },
        });
        assert.equal(issued.status(), 200, await issued.text());
        const credential = await issued.json();
        const credentialPeerUrl = `tcp://${gatewayHost}:${configPort}`;
        for (const [index, hostname] of ['e2e-temp-a', 'e2e-temp-b'].entries()) {
            credentialCores.push(startCredentialCore(
                credentialConfigs[index], network.network_name, credential.credential_secret,
                credentialPeerUrl, hostname, credentialRpcPorts[index],
            ));
        }
        const onlinePeers = await waitFor(async () => {
            const { credentials } = await api(context, `/networks/${networkId}/credentials`);
            const peers = credentials.find(item => item.credential_id === 'e2e-shared')?.online_peers;
            return peers?.length === 2 ? peers : null;
        }, 'both credential peers online', 45000);
        assert.deepEqual(onlinePeers.map(peer => peer.hostname).sort(), ['e2e-temp-a', 'e2e-temp-b']);
        assert.equal(new Set(onlinePeers.map(peer => peer.peer_id)).size, 2);
        const { temporary_peers: memberPeers } = await api(context, `/networks/${networkId}/members`);
        assert.deepEqual(memberPeers.map(peer => peer.hostname).sort(), ['e2e-temp-a', 'e2e-temp-b']);
        await waitFor(async () => credentialRpcPorts.every(port =>
            credentialPeers(port).some(peer => peer.hostname === gatewayHostname)),
        'both credential Cores connected to Gateway');
        await page.reload();
        await page.getByRole('cell', { name: /e2e-temp-a/ }).waitFor();
        await page.getByRole('cell', { name: /e2e-temp-b/ }).waitFor();
        await page.getByRole('tab', { name: 'Credentials' }).click();
        await page.getByRole('cell', { name: /e2e-temp-a/ }).waitFor();
        await page.getByRole('cell', { name: /e2e-temp-b/ }).waitFor();
        const revoked = await context.request.delete(`/api/v1/networks/${networkId}/credentials/e2e-shared`);
        assert.equal(revoked.status(), 204, await revoked.text());
        assert.deepEqual((await api(context, `/networks/${networkId}/members`)).temporary_peers, []);
        await waitFor(async () => credentialRpcPorts.every(port =>
            !credentialPeers(port).some(peer => peer.hostname === gatewayHostname)),
        'revoked Core peers disconnected from Gateway');
        await delay(6000);
        assert.ok(credentialRpcPorts.every(port =>
            !credentialPeers(port).some(peer => peer.hostname === gatewayHostname)),
        'revoked credential Cores must not reconnect to Gateway');
        assert.deepEqual((await api(context, `/networks/${networkId}/members`)).temporary_peers, [],
            'revoked credential peers must not reconnect');
        for (const [index, credentialCore] of credentialCores.entries()) {
            await stopCore(credentialCore, credentialConfigs[index]);
        }
        credentialCores.length = 0;

        const invalidMemberUpdate = await context.request.patch(`/api/v1/networks/${networkId}/members/${machineId}`, {
            data: { proxy_cidrs: ['2001:db8::/64'] },
        });
        assert.equal(invalidMemberUpdate.status(), 400, await invalidMemberUpdate.text());
        const memberUpdate = await context.request.patch(`/api/v1/networks/${networkId}/members/${machineId}`, {
            data: { proxy_cidrs: ['198.18.240.0/24'] },
        });
        assert.equal(memberUpdate.status(), 200, await memberUpdate.text());

        await page.getByRole('tab', { name: 'Access Control' }).click();
        await page.getByRole('button', { name: 'Add Rule' }).click();
        const drawer = page.locator('.p-drawer');
        await drawer.locator('#acl-rule-name').fill('DNS and ping');
        await drawer.locator('.p-multiselect').filter({ hasText: 'Search and choose the members that initiate access' }).click();
        await page.getByRole('option', { name: /e2e-device/ }).click();
        await page.keyboard.press('Escape');
        await drawer.locator('.p-multiselect').filter({ hasText: 'Search and choose target members or subnets' }).click();
        await page.getByRole('option', { name: /198\.18\.240\.0\/24/ }).click();
        await page.keyboard.press('Escape');
        await drawer.locator('label').filter({ hasText: 'UDP' }).locator('input[type="checkbox"]').check();
        await drawer.locator('label').filter({ hasText: 'ICMP' }).locator('input[type="checkbox"]').check();
        await drawer.getByRole('button', { name: 'DNS 53' }).click();
        await drawer.getByRole('button', { name: 'Save Rule' }).click();
        const saveResponse = page.waitForResponse(response =>
            response.url().endsWith(`/api/v1/networks/${networkId}/acl-policy`)
            && response.request().method() === 'PUT');
        await page.getByRole('button', { name: 'Save Policy' }).click();
        const response = await saveResponse;
        assert.equal(response.status(), 200, await response.text());
        await page.getByText('Access policy saved').waitFor();

        const saved = await api(context, `/networks/${networkId}/acl-policy`);
        assert.equal(saved.policy.rules.length, 1);
        assert.equal(saved.policy.rules[0].sources[0].type, 'member');
        assert.deepEqual(saved.policy.rules[0].destinations[0], {
            type: 'subnet', member_id: saved.policy.rules[0].sources[0].member_id,
            cidrs: ['198.18.240.0/24'],
        });
        const deletion = await context.request.delete(`/api/v1/networks/${networkId}/members/${machineId}`);
        assert.equal(deletion.status(), 204, await deletion.text());
        const remaining = await api(context, `/networks/${networkId}/acl-policy`);
        assert.equal(remaining.policy.rules.length, 0);

        const addAgain = await context.request.post(`/api/v1/networks/${networkId}/members`, {
            data: { device_ids: [machineId] },
        });
        assert.equal(addAgain.status(), 204, await addAgain.text());
        await waitFor(async () => {
            const { members } = await api(context, `/networks/${networkId}/members`);
            return members.find(member => member.device_id === machineId && member.running);
        }, 'restored Core instance', 45000);
        assert.ok((await readdir(coreConfig)).includes(`${networkId}.toml`));

        await stopCore(core, coreConfig);
        core = undefined;
        const offlineDelete = await context.request.delete(`/api/v1/networks/${networkId}/members/${machineId}`);
        assert.equal(offlineDelete.status(), 204, await offlineDelete.text());
        await stopWeb(web);
        web = startWeb(database, apiPort, configPort, gatewayHost);
        await waitFor(async () => (await fetch(`${base}/api_meta.js`)).ok, 'restarted Web server');
        await login(page);
        core = startCore(coreConfig, enrollmentUrl);
        await waitFor(async () => {
            const { machines } = await api(context, '/machines');
            return machines.some(machine => machine.info.hostname === 'e2e-device' && machine.online);
        }, 'Core reconnect after Web restart');
        await waitFor(async () => {
            const state = await api(context, `/machines/${machineId}/networks`);
            return state.running_inst_ids?.length === 0;
        }, 'offline managed config removal', 45000);
        await waitFor(async () => !(await readdir(coreConfig)).includes(`${networkId}.toml`),
            'removed Core config file');
        assert.deepEqual((await api(context, `/networks/${networkId}/members`)).members, []);
        assert.equal((await context.request.post(`/api/v1/devices/${machineId}/revoke`)).status(), 204);
        await waitFor(async () => !(await api(context, '/machines')).machines.some(
            machine => machine.info.machine_id === machineId && machine.online), 'revoked device disconnected');
        assert.equal((await api(context, '/devices')).devices.find(device => device.machine_id === machineId)?.status, 'revoked');
    } catch (error) {
        throw new Error(`${error.message}\nWeb logs:\n${web.logs()}\nCore logs:\n${core?.logs() ?? ''}\nCredential Core logs:\n${credentialCores.map(item => item.logs()).join('\n')}`, { cause: error });
    } finally {
        await browser?.close();
        for (const [index, credentialCore] of credentialCores.entries()) {
            await stopCore(credentialCore, credentialConfigs[index]);
        }
        await stopCore(core, coreConfig);
        await stopWeb(web);
        await rm(temp, { recursive: true, force: true });
    }
});

// Requires Linux, a privileged rust container sharing the repository path,
// iproute2, Python 3, TUN, and built Web/Core/CLI binaries plus Chromium.
test('two managed nodes enforce group policy and survive restart and revocation', { timeout: 300000 }, async () => {
    buildCoreForDocker();
    const temp = await mkdtemp(join(repo, '.central-e2e-'));
    const database = join(temp, 'web.db');
    const suffix = randomUUID().slice(0, 7);
    const bridge = `ce${suffix}`;
    const subnet = `10.245.${170 + Math.floor(Math.random() * 50)}`;
    const gateway = `${subnet}.1`;
    const apiPort = await freePort();
    const configPort = await freePort();
    const proxyPort = await freePort();
    const base = `http://127.0.0.1:${apiPort}`;
    const nodes = ['a', 'b'].map((name, i) => ({ name, id: randomUUID(), ns: `ce-${suffix}-${name}`, ip: `${subnet}.${10 + i}`, config: join(temp, name) }));
    let web, browser;
    let bridgeCreated = false;
    const namespaces = [];
    const processes = [];
    const execNs = (node, ...args) => docker('ip', 'netns', 'exec', node.ns, ...args);
    const runProcess = (label, ...args) => {
        const config = join(temp, label);
        const child = spawn('docker', ['exec', 'rust', 'sh', '-c', 'echo $$ > "$1/core.pid"; shift; exec "$@"', label, config, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
        let output = '';
        for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output = (output + chunk).slice(-12000); });
        const process = { child, logs: () => output, config };
        processes.push(process);
        return process;
    };
    const startNode = node => runProcess(node.name, 'ip', 'netns', 'exec', node.ns, coreBinary,
        '--config-server', node.enrollmentUrl, '--machine-id', node.id, '--config-dir', node.config, '--state-dir', node.config,
        '--no-listener', '--no-tun', '--hostname', `e2e-${node.name}`, '--console-log-level', 'error');
    const request = async (context, method, path, data, status = 200) => {
        const response = await context.request.fetch(`/api/v1${path}`, { method, ...(data === undefined ? {} : { data }) });
        const text = await response.text();
        assert.equal(response.status(), status, `${method} ${path}: ${text}`);
        return text ? JSON.parse(text) : undefined;
    };
    try {
        for (const node of nodes) await mkdir(node.config);
        for (const name of ['proxy', 'echo']) await mkdir(join(temp, name));
        docker('ip', 'link', 'add', bridge, 'type', 'bridge'); bridgeCreated = true;
        docker('ip', 'addr', 'add', `${gateway}/24`, 'dev', bridge);
        docker('ip', 'link', 'set', bridge, 'up');
        for (const node of nodes) {
            docker('ip', 'netns', 'add', node.ns); namespaces.push(node.ns);
            const veth = `v${suffix}${node.name}`;
            docker('ip', 'link', 'add', veth, 'type', 'veth', 'peer', 'name', 'eth0', 'netns', node.ns);
            docker('ip', 'link', 'set', veth, 'master', bridge);
            docker('ip', 'link', 'set', veth, 'up');
            execNs(node, 'ip', 'link', 'set', 'lo', 'up');
            execNs(node, 'ip', 'addr', 'add', `${node.ip}/24`, 'dev', 'eth0');
            execNs(node, 'ip', 'link', 'set', 'eth0', 'up');
        }
        const host = docker('sh', '-c', 'ip route').match(/default via ([\d.]+)/)?.[1];
        assert.ok(host, 'Docker bridge gateway missing');
        const proxyScript = join(temp, 'proxy.py');
        await writeFile(proxyScript, `import socket,socketserver,threading\nclass H(socketserver.BaseRequestHandler):\n def handle(self):\n  remote=socket.create_connection(('${host}',${configPort}))\n  def copy(a,b):\n   try:\n    while True:\n     data=a.recv(65536)\n     if not data: break\n     b.sendall(data)\n   except OSError: pass\n   finally:\n    try: b.shutdown(socket.SHUT_WR)\n    except OSError: pass\n  t=threading.Thread(target=copy,args=(self.request,remote));t.start();copy(remote,self.request);t.join();remote.close()\nclass S(socketserver.ThreadingTCPServer):\n allow_reuse_address=True\n daemon_threads=True\nS(('${gateway}',${proxyPort}),H).serve_forever()\n`);
        runProcess('proxy', 'python3', proxyScript);
        web = startWeb(database, apiPort, configPort, gateway, proxyPort, true);
        await waitFor(async () => (await fetch(`${base}/api_meta.js`)).ok, 'Web server');
        seedUser(database);
        browser = await chromium.launch({ headless: true });
        const context = await browser.newContext({ baseURL: base });
        await context.addInitScript(() => localStorage.setItem('lang', 'en'));
        const page = await context.newPage();
        await login(page);
        for (const node of nodes) {
            const key = await request(context, 'POST', '/enrollment-keys', { expires_in_seconds: 600, max_uses: 1, default_groups: [] });
            node.enrollmentUrl = key.command.match(/-w '(tcp:\/\/[^']+)'$/)?.[1];
            assert.ok(node.enrollmentUrl, 'missing setup URL');
            const endpoint = new URL(node.enrollmentUrl);
            assert.equal(endpoint.host, `${gateway}:${proxyPort}`);
            const token = endpoint.pathname.slice(1);
            assert.match(token, /^ets_[A-Za-z0-9_-]+$/);
            node.process = startNode(node);
            await waitFor(async () => (await api(context, '/devices')).devices.some(device => device.machine_id === node.id && device.status === 'pending'), `pending ${node.name}`);
            await waitFor(async () => {
                const response = await context.request.post(`/api/v1/devices/${node.id}/approve`, { data: { groups: [] } });
                assert.ok([200, 409].includes(response.status()), await response.text());
                return response.ok();
            }, `approval ${node.name}`);
            await waitFor(async () => (await api(context, '/machines')).machines.some(machine => sameMachineId(machine.info?.machine_id, node.id) && machine.online), `online ${node.name}`);
            node.tokenFile = await waitFor(async () => (await readdir(node.config)).find(name => name.startsWith(`web-token-${node.id}-`)), `persisted token ${node.name}`);
            node.token = await readFile(join(node.config, node.tokenFile), 'utf8');
            assert.ok(node.token && node.token !== token, 'node token must replace setup key');
        }
        const network = await request(context, 'POST', '/networks', { settings: { display_name: 'Acceptance', network_name: `acceptance-${suffix}`, networking_method: 'Gateway', virtual_cidr: '10.88.99.0/24', secure_mode: true } });
        const id = network.network_id;
        const path = `/networks/${id}`;
        await request(context, 'POST', `${path}/members`, { device_ids: nodes.map(node => node.id) }, 204);
        await waitFor(async () => (await api(context, `${path}/members`)).members.filter(member => member.running).length === 2, 'managed members');
        for (const node of nodes) await request(context, 'PUT', `${path}/members/${node.id}/config`, { config: { no_tun: false, disable_ipv6: true, multi_thread: false, dev_name: `et${node.name}`, listener_urls: ['tcp://0.0.0.0:11010'], disable_udp_hole_punching: true, disable_tcp_hole_punching: true, disable_upnp: true } });
        const members = await waitFor(async () => {
            const current = (await api(context, `${path}/members`)).members;
            return current.length === 2 && current.every(member => member.running && member.runtime_virtual_ipv4) ? current : null;
        }, 'member addresses', 45000);
        for (const node of nodes) {
            const member = members.find(item => item.device_id === node.id);
            node.memberId = member.member_id;
            node.vip = member.runtime_virtual_ipv4.split('/')[0];
        }
        const [a, b] = nodes;
        const groups = [{ id: randomUUID(), name: 'developers', member_ids: [a.memberId] }, { id: randomUUID(), name: 'database', member_ids: [b.memberId] }];
        await request(context, 'PUT', `${path}/groups`, { groups });
        execNs(b, 'ip', 'addr', 'add', '198.18.240.1/24', 'dev', 'lo');
        await request(context, 'PATCH', `${path}/members/${b.id}`, { proxy_cidrs: ['198.18.240.0/24'] });
        await waitFor(async () => JSON.stringify(await nodeRpc(context, id, 'list_route', a.id)).includes('198.18.240.0/24'), 'subnet route', 45000);
        assert.ok((await nodeRpc(context, id, 'list_route', a.id)).routes.some(route => route.hostname === 'e2e-b' || JSON.stringify(route.proxy_cidrs ?? []).includes('198.18.240.0/24')), 'target route missing before revocation');
        const echoScript = join(temp, 'echo.py');
        await writeFile(echoScript, `import socket,threading\ndef udp():\n s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM);s.bind(('0.0.0.0',5432))\n while True:\n  d,a=s.recvfrom(1024);s.sendto(d,a)\ndef tcp(port):\n s=socket.socket();s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);s.bind(('0.0.0.0',port));s.listen()\n while True:\n  c,a=s.accept();c.sendall(c.recv(1024));c.close()\nfor p in [22,5432]: threading.Thread(target=tcp,args=(p,),daemon=True).start()\nthreading.Thread(target=udp,daemon=True).start()\nthreading.Event().wait()\n`);
        runProcess('echo', 'ip', 'netns', 'exec', b.ns, 'python3', echoScript);
        const probe = (host, protocol, port) => spawnSync('docker', ['exec', 'rust', 'ip', 'netns', 'exec', a.ns, 'python3', '-c', `import socket;s=socket.socket(socket.AF_INET,socket.${protocol === 'tcp' ? 'SOCK_STREAM' : 'SOCK_DGRAM'});s.settimeout(2);s.connect(('${host}',${port}));s.send(b'test');assert s.recv(1024)==b'test'`], { timeout: 5000 }).status === 0;
        for (const [protocol, port] of [['tcp', 5432], ['tcp', 22], ['udp', 5432]]) await waitFor(async () => probe(b.vip, protocol, port), `baseline ${protocol}/${port}`, 45000);
        await waitFor(async () => probe('198.18.240.1', 'tcp', 5432), 'baseline subnet traffic');
        const groupRule = { id: 'developers-database', name: 'developers to database', enabled: true, action: 'allow', sources: [{ type: 'group', name: 'developers' }], destinations: [{ type: 'group', name: 'database' }], protocols: [{ protocol: 'tcp', ports: ['5432'], stateful: true }] };
        const subnetRule = { ...groupRule, id: 'developers-subnet', name: 'developers to subnet', destinations: [{ type: 'subnet', member_id: b.memberId, cidrs: ['198.18.240.0/24'] }] };
        const before = await api(context, `${path}/acl-policy`);
        await request(context, 'PUT', `${path}/acl-policy`, { policy: { default_action: 'deny', rules: [groupRule, subnetRule] }, expected_revision: before.revision });
        await waitFor(async () => probe(b.vip, 'tcp', 5432)
            && !probe(b.vip, 'tcp', 22) && !probe(b.vip, 'udp', 5432)
            && probe('198.18.240.1', 'tcp', 5432), 'group ACL and subnet forwarding enforcement');
        const stats = await nodeRpc(context, id, 'get_acl_stats', b.id, 'api.instance.AclManageRpcService');
        assert.ok(JSON.stringify(stats).includes('developers-database'), 'live ACL rule stats missing');
        const topology = await waitFor(async () => {
            const value = await api(context, `${path}/topology`);
            return nodes.every(node => value.nodes.some(item => item.member_id === node.memberId && item.online)) && value.links.length ? value : null;
        }, 'live topology');
        assert.ok(topology.links.length);
        const peers = await nodeRpc(context, id, 'list_peer', a.id);
        assert.ok(peers.peer_infos?.length, 'live peers missing');
        const snapshot = { network: await api(context, path), ipam: await api(context, `${path}/ipam`), policy: await api(context, `${path}/acl-policy`) };
        for (const node of nodes) await stopCore(node.process, node.config);
        await stopWeb(web);
        web = startWeb(database, apiPort, configPort, gateway, proxyPort, true);
        await waitFor(async () => (await fetch(`${base}/api_meta.js`)).ok, 'restarted Web');
        await login(page);
        for (const node of nodes) node.process = startNode(node);
        await waitFor(async () => (await api(context, `${path}/members`)).members.filter(member => member.running).length === 2, 'restarted members', 45000);
        assert.deepEqual(await api(context, path), snapshot.network);
        assert.deepEqual(await api(context, `${path}/ipam`), snapshot.ipam);
        assert.deepEqual(await api(context, `${path}/acl-policy`), snapshot.policy);
        await waitFor(async () => probe(b.vip, 'tcp', 5432), 'policy after restart');
        await request(context, 'POST', `/devices/${b.id}/revoke`, undefined, 204);
        await waitFor(async () => !(await api(context, '/machines')).machines.some(machine => sameMachineId(machine.info?.machine_id, b.id) && machine.online), 'revoked session disconnected');
        await waitFor(async () => !(await api(context, `${path}/topology`)).nodes.some(node => node.member_id === b.memberId && node.online), 'revoked topology');
        await waitFor(async () => !(await nodeRpc(context, id, 'list_route', a.id)).routes?.some(route => route.hostname === 'e2e-b' || JSON.stringify(route.proxy_cidrs ?? []).includes('198.18.240.0/24')), 'revoked route removed');
        await stopCore(b.process, b.config);
        assert.equal(await readFile(join(b.config, b.tokenFile), 'utf8'), b.token, 'restart must use the revoked persisted token');
        b.process = startNode(b);
        await delay(6000);
        assert.equal((await api(context, '/devices')).devices.find(device => device.machine_id === b.id)?.status, 'revoked');
        assert.ok(!(await api(context, '/machines')).machines.some(machine => sameMachineId(machine.info?.machine_id, b.id) && machine.online), 'revoked persisted token reconnected');
        assert.ok(!(await nodeRpc(context, id, 'list_route', a.id)).routes?.some(route => route.hostname === 'e2e-b' || JSON.stringify(route.proxy_cidrs ?? []).includes('198.18.240.0/24')), 'revoked route returned');
    } catch (error) {
        throw new Error(`${error.message}\nWeb logs:\n${web?.logs() ?? ''}\nProcess logs:\n${processes.map(process => process.logs()).join('\n')}`, { cause: error });
    } finally {
        await browser?.close();
        for (const process of processes.reverse()) await stopCore(process, process.config);
        if (web) await stopWeb(web);
        for (const namespace of namespaces) { try { docker('ip', 'netns', 'del', namespace); } catch {} }
        if (bridgeCreated) { try { docker('ip', 'link', 'del', bridge); } catch {} }
        await rm(temp, { recursive: true, force: true });
    }
});
