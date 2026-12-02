import { ref } from 'vue';
import type { AxiosInstance, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import type {
    AclPolicy,
    AuditEvent,
    BlockedDevice,
    CentralNetworkDetail,
    CentralNetworkMember,
    ConsoleInfo,
    EnrollmentKey,
    IpamInfo,
    ManagedDevice,
    NetworkGroup,
    NetworkRelaysInfo,
    TopologyInfo,
} from './api';

export type DevScenario = 'live' | 'empty' | 'rich' | 'degraded' | 'pending' | 'external';

interface MockState {
    consoleInfo: ConsoleInfo;
    machines: Array<Record<string, unknown>>;
    devices: ManagedDevice[];
    blocked: BlockedDevice[];
    keys: EnrollmentKey[];
    networks: CentralNetworkDetail[];
    members: CentralNetworkMember[];
    groups: NetworkGroup[];
    policy: AclPolicy;
    topology: TopologyInfo | null;
    relays: NetworkRelaysInfo;
    ipam: IpamInfo;
    events: AuditEvent[];
}

const STORAGE_KEY = 'et-dev-mock-scenario';

function readScenario(): DevScenario {
    try {
        const stored = sessionStorage.getItem(STORAGE_KEY);
        if (stored === 'empty' || stored === 'rich' || stored === 'degraded' || stored === 'pending' || stored === 'external') {
            return stored;
        }
    } catch {
        // Ignore storage errors.
    }
    return 'live';
}

export const devScenario = ref<DevScenario>(readScenario());

export function setDevScenario(next: DevScenario) {
    devScenario.value = next;
    try {
        if (next === 'live') sessionStorage.removeItem(STORAGE_KEY);
        else sessionStorage.setItem(STORAGE_KEY, next);
    } catch {
        // Ignore storage errors.
    }
    window.location.reload();
}

const uuidObj = (n: number) => ({ part1: 0, part2: 0, part3: 0, part4: n });
const uuidStr = (n: number) => `00000000-0000-0000-0000-${n.toString(16).padStart(12, '0')}`;

function createMockState(scenario: Exclude<DevScenario, 'live'>): MockState {
    const nowSec = Math.floor(Date.now() / 1000);
    const nowIso = new Date().toISOString();

    if (scenario === 'empty') {
        return {
            consoleInfo: { username: 'dev-admin', display_username: 'Dev Admin', config_server_protocol: 'tcp', config_server_port: 22020, config_server_host: 'tcp://127.0.0.1:22020', webhook_auth: false, legacy_username_tokens: true },
            machines: [],
            devices: [],
            blocked: [],
            keys: [],
            networks: [],
            members: [],
            groups: [],
            policy: { default_action: 'allow', rules: [] },
            topology: null,
            relays: { gateway: 'tcp://127.0.0.1:22020', peer_urls: [], relay_data: false },
            ipam: { cidr: null, available_count: 0, allocations: [] },
            events: [],
        };
    }

    if (scenario === 'external') {
        return {
            consoleInfo: { username: 'ext-user', display_username: 'External User', config_server_protocol: 'udp', config_server_port: 22020, config_server_host: 'udp://console.example.com:22020', webhook_auth: true, legacy_username_tokens: true },
            machines: [
                { client_url: 'udp://198.51.100.10:11010', online: true, info: { hostname: 'office-gateway', machine_id: uuidObj(1), easytier_version: '2.7.1', report_time: '2026-12-03 10:00:00', running_network_instances: [uuidObj(100)] }, location: { country: 'US', region: 'CA', city: 'San Jose' }, networks: [] },
            ],
            devices: [],
            blocked: [],
            keys: [],
            networks: [],
            members: [],
            groups: [],
            policy: { default_action: 'allow', rules: [] },
            topology: null,
            relays: { gateway: null, peer_urls: [], relay_data: false },
            ipam: { cidr: null, available_count: 0, allocations: [] },
            events: [],
        };
    }

    const isDegraded = scenario === 'degraded';
    const isPending = scenario === 'pending';

    return {
        consoleInfo: { username: 'dev-admin', display_username: 'Dev Admin', config_server_protocol: 'tcp', config_server_port: 22020, config_server_host: 'tcp://127.0.0.1:22020', webhook_auth: false, legacy_username_tokens: true },
        machines: [
            { client_url: 'tcp://192.0.2.10:11010', online: true, info: { hostname: 'dev-laptop', machine_id: uuidObj(1), easytier_version: '2.7.1', report_time: '2026-12-03 10:00:00', running_network_instances: [uuidObj(100)] }, location: { country: 'CN', region: 'Shanghai', city: 'Shanghai' }, networks: [] },
            { client_url: 'tcp://192.0.2.11:11010', online: !isDegraded, last_seen: '2026-12-02T18:00:00Z', info: { hostname: 'db-server', machine_id: uuidObj(2), easytier_version: '2.7.1', report_time: '2026-12-03 10:00:00', running_network_instances: [uuidObj(100)] }, location: { country: 'CN', region: 'Beijing', city: 'Beijing' }, networks: [] },
            { client_url: 'tcp://192.0.2.12:11010', online: true, info: { hostname: 'edge-gateway', machine_id: uuidObj(3), easytier_version: '2.7.1', report_time: '2026-12-03 10:00:00', running_network_instances: [uuidObj(100)] }, location: { country: 'SG', region: '', city: 'Singapore' }, networks: [] },
            { client_url: 'tcp://192.0.2.13:11010', online: false, last_seen: '2026-12-01T09:15:00Z', info: { hostname: 'ci-runner-01', machine_id: uuidObj(4), easytier_version: '2.7.0', report_time: '2026-12-01 09:15:00', running_network_instances: [] }, location: { country: 'US', region: 'CA', city: 'San Jose' }, networks: [] },
        ],
        devices: [
            { machine_id: uuidStr(1), hostname: 'dev-laptop', status: 'active' },
            { machine_id: uuidStr(2), hostname: 'db-server', status: 'active' },
            { machine_id: uuidStr(3), hostname: 'edge-gateway', status: 'active' },
            { machine_id: uuidStr(4), hostname: 'ci-runner-01', status: 'revoked' },
            ...(isPending
                ? [
                    { machine_id: uuidStr(5), hostname: 'branch-router-01', status: 'pending' },
                    { machine_id: uuidStr(6), hostname: 'contractor-macbook', status: 'pending' },
                ]
                : []),
        ],
        blocked: isPending
            ? [{ id: uuidStr(9), user_id: 1, hostname: 'unknown-probe-host', blocked_time: nowIso, attempt_count: 4, last_attempt_time: nowIso }]
            : [],
        keys: [
            { id: uuidStr(301), network_id: 'net-prod', expires_at: nowSec + 86400 * 7, remaining_uses: 5 },
            { id: uuidStr(302), network_id: null, expires_at: nowSec + 3600, remaining_uses: isDegraded ? 0 : 1 },
        ],
        networks: [
            { network_id: 'net-prod', display_name: 'Prod', network_name: 'prod-mesh', networking_method: 'Gateway', virtual_cidr: '10.126.126.0/24', secure_mode: true, transport_profile: 'balanced', peer_urls: [], member_count: 3, online_member_count: isDegraded ? 2 : 3 },
            { network_id: 'net-lab', display_name: 'Home Lab', network_name: 'lab-mesh', networking_method: 'Manual', virtual_cidr: '10.200.0.0/24', secure_mode: false, transport_profile: 'tcp_first', peer_urls: ['tcp://192.0.2.20:11010'], member_count: 1, online_member_count: 0 },
        ],
        members: [
            { member_id: uuidStr(101), device_id: uuidStr(1), hostname: 'dev-laptop', hostname_override: null, virtual_ipv4: '10.126.126.1', online: true, running: true, runtime_virtual_ipv4: '10.126.126.1', version: '2.7.1', error_msg: null, proxy_cidrs: [] },
            { member_id: uuidStr(102), device_id: uuidStr(2), hostname: 'db-server', hostname_override: null, virtual_ipv4: '10.126.126.2', online: !isDegraded, running: !isDegraded, runtime_virtual_ipv4: isDegraded ? null : '10.126.126.2', version: '2.7.1', error_msg: isDegraded ? 'Tunnel handshake timed out' : null, proxy_cidrs: ['192.168.50.0/24'] },
            { member_id: uuidStr(103), device_id: uuidStr(3), hostname: 'edge-gateway', hostname_override: null, virtual_ipv4: '10.126.126.3', online: true, running: true, runtime_virtual_ipv4: '10.126.126.3', version: '2.7.1', error_msg: null, proxy_cidrs: ['10.88.0.0/16'] },
        ],
        groups: [
            { id: uuidStr(201), name: 'developers', member_ids: [uuidStr(101)] },
            { id: uuidStr(202), name: 'database', member_ids: [uuidStr(102)] },
            { id: uuidStr(203), name: 'edge-nodes', member_ids: [uuidStr(103)] },
        ],
        policy: {
            default_action: 'deny',
            rules: [
                { id: 'r1', name: 'Allow Postgres', enabled: true, action: 'allow', sources: [{ type: 'group', name: 'developers' }], destinations: [{ type: 'group', name: 'database' }], protocols: [{ protocol: 'tcp', ports: ['5432'], stateful: true }] },
                { id: 'r2', name: 'Block Edge DB', enabled: true, action: 'deny', sources: [{ type: 'group', name: 'edge-nodes' }], destinations: [{ type: 'group', name: 'database' }], protocols: [{ protocol: 'tcp', ports: ['5432'], stateful: false }] },
                { id: 'r3', name: 'Allow LAN Subnet', enabled: true, action: 'allow', sources: [{ type: 'group', name: 'developers' }], destinations: [{ type: 'subnet', member_id: uuidStr(102), cidrs: ['192.168.50.0/24'] }], protocols: [{ protocol: 'icmp', ports: [], stateful: false }] },
            ],
        },
        topology: {
            revision: 'dev-r1',
            generated_at: isDegraded ? '2026-01-01T00:00:00Z' : nowIso,
            nodes: [
                { member_id: uuidStr(101), device_id: uuidStr(1), hostname: 'dev-laptop', virtual_ipv4: '10.126.126.1', online: true, relay: false, runtime_available: true },
                { member_id: uuidStr(102), device_id: uuidStr(2), hostname: 'db-server', virtual_ipv4: '10.126.126.2', online: !isDegraded, relay: false, runtime_available: !isDegraded },
                { member_id: uuidStr(103), device_id: uuidStr(3), hostname: 'edge-gateway', virtual_ipv4: '10.126.126.3', online: true, relay: true, runtime_available: true },
            ],
            links: [
                { source_member_id: uuidStr(101), target_member_id: uuidStr(102), kind: 'p2p', transport: 'quic', latency_ms: 8, rx_bytes: 524288, tx_bytes: 1048576, last_seen: nowIso },
                { source_member_id: uuidStr(101), target_member_id: uuidStr(103), kind: 'p2p', transport: 'tcp', latency_ms: 21, rx_bytes: 102400, tx_bytes: 204800, last_seen: nowIso },
                { source_member_id: uuidStr(102), target_member_id: uuidStr(103), kind: 'relay', transport: null, latency_ms: 48, rx_bytes: 65536, tx_bytes: 32768, last_seen: nowIso },
            ],
            gateway: { configured: true, online: !isDegraded, relay_data: true },
            incomplete: isDegraded,
        },
        relays: { gateway: 'tcp://127.0.0.1:22020', peer_urls: ['wss://relay.example.com/et'], relay_data: true },
        ipam: {
            cidr: '10.126.126.0/24',
            available_count: 250,
            allocations: [
                { member_id: uuidStr(101), address: '10.126.126.1', source: 'allocated', status: 'assigned' },
                { member_id: uuidStr(102), address: '10.126.126.2', source: 'explicit', status: 'assigned' },
                { member_id: uuidStr(103), address: '10.126.126.3', source: 'allocated', status: 'assigned' },
            ],
        },
        events: [
            { id: 'e1', event_type: 'acl_policy.updated', target_type: 'network', target_id: 'net-prod', details: { rules: 3, default_action: 'deny' }, created_at: nowSec - 120 },
            { id: 'e2', event_type: 'device.approved', target_type: 'device', target_id: uuidStr(1), details: { hostname: 'dev-laptop' }, created_at: nowSec - 600 },
            { id: 'e3', event_type: 'enrollment_key.created', target_type: 'enrollment_key', target_id: uuidStr(301), details: { max_uses: 5 }, created_at: nowSec - 1800 },
        ],
    };
}

let cachedScenario: DevScenario | null = null;
let mockState: MockState | null = null;

function getState(): MockState | null {
    if (devScenario.value === 'live') return null;
    if (cachedScenario !== devScenario.value || !mockState) {
        cachedScenario = devScenario.value;
        mockState = createMockState(devScenario.value);
    }
    return mockState;
}

export function attachDevMockAdapter(client: AxiosInstance) {
    if (!import.meta.env.DEV) return;
    const defaultAdapter = client.defaults.adapter;
    client.defaults.adapter = async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
        const state = getState();
        if (!state) {
            if (typeof defaultAdapter === 'function') return defaultAdapter(config);
            throw new Error('No default axios adapter available');
        }

        const method = (config.method || 'get').toUpperCase();
        const rawUrl = (config.url || '').split('?')[0];
        const path = rawUrl.startsWith('/api/v1') ? rawUrl.slice('/api/v1'.length) : rawUrl;
        const body = typeof config.data === 'string' ? JSON.parse(config.data || '{}') : (config.data ?? {});

        let data: unknown = {};
        if (path === '/auth/oidc/config') data = { enabled: true };
        else if (path === '/auth/login' || path === '/auth/check_login_status') data = { success: true };
        else if (path === '/console-info') data = state.consoleInfo;
        else if (path === '/summary') data = { device_count: state.machines.length };
        else if (path === '/machines') data = { machines: state.machines };
        else if (path === '/devices') data = { devices: state.devices };
        else if (path === '/blocked-devices') data = { blocked: state.blocked };
        else if (path === '/audit-events') data = { events: state.events };
        else if (path === '/networks/gateway-info') data = { enabled: Boolean(state.relays.gateway), peer_url: state.relays.gateway ?? undefined, relay_data: state.relays.relay_data };
        else if (path === '/enrollment-keys') {
            if (method === 'POST') {
                const created = { id: uuidStr(350 + state.keys.length), network_id: body.network_id ?? null, expires_at: Math.floor(Date.now() / 1000) + (body.expires_in_seconds || 86400), remaining_uses: body.max_uses || 1 };
                state.keys.push(created);
                data = { ...created, command: `easytier-core -w 'tcp://127.0.0.1:22020/ets_dev_mock_token_${state.keys.length}'` };
            } else {
                data = { keys: state.keys };
            }
        } else if (path === '/networks') {
            if (method === 'POST') {
                const net = { ...body.settings, network_id: `net-${state.networks.length + 1}`, network_name: `mesh-${state.networks.length + 1}`, member_count: 0, online_member_count: 0 };
                state.networks.push(net);
                data = net;
            } else {
                data = { networks: state.networks };
            }
        } else if (/^\/networks\/[^/]+$/.test(path)) {
            const netId = path.split('/')[2];
            const net = state.networks.find(n => n.network_id === netId) ?? state.networks[0];
            if (method === 'PATCH' && net) Object.assign(net, body.settings);
            data = net ?? {};
        } else if (path.endsWith('/members')) {
            data = { members: state.members, temporary_peers: [] };
        } else if (path.endsWith('/groups')) {
            if (method === 'PUT') state.groups = body.groups;
            data = { groups: state.groups };
        } else if (path.endsWith('/acl-policy')) {
            if (method === 'PUT') state.policy = body.policy;
            data = { policy: state.policy, groups: state.groups, revision: 'dev-rev' };
        } else if (path.endsWith('/topology')) {
            data = state.topology ?? { revision: 'empty', generated_at: new Date().toISOString(), nodes: [], links: [], gateway: { configured: false, online: false, relay_data: false }, incomplete: false };
        } else if (path.endsWith('/relays')) {
            data = state.relays;
        } else if (path.endsWith('/ipam')) {
            if (method === 'PUT') state.ipam = { ...state.ipam, cidr: body.cidr };
            data = state.ipam;
        } else if (/^\/devices\/[^/]+\/approve$/.test(path)) {
            const mId = path.split('/')[2];
            const dev = state.devices.find(d => d.machine_id === mId);
            if (dev) dev.status = 'active';
            data = { device: dev };
        } else if (/^\/devices\/[^/]+\/revoke$/.test(path)) {
            const mId = path.split('/')[2];
            const dev = state.devices.find(d => d.machine_id === mId);
            if (dev) dev.status = 'revoked';
            data = {};
        }

        return {
            data,
            status: 200,
            statusText: 'OK',
            headers: {},
            config,
        };
    };
}
