<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { v4 as uuidv4 } from 'uuid';
import { Button, InputText, Message, MultiSelect, Select, Tag } from 'primevue';
import ApiClient, { type AuditEvent, type CentralNetworkMember, type CentralNetworkSummary, type EnrollmentKey, type IpamInfo, type ManagedDevice, type NetworkGroup, type TopologyInfo } from '../modules/api';

const props = defineProps<{ api: ApiClient }>();
const { locale } = useI18n();
const en = { title:'Management', intro:'Enrollment, groups, addresses, topology and audit', devices:'Devices', groups:'Groups', ipam:'IPAM', topology:'Topology', audit:'Audit events', network:'Network', refresh:'Refresh', createKey:'Create enrollment key', oneTime:'Copy this command now. It will not be shown again.', copy:'Copy', dismiss:'Dismiss', approve:'Approve', revoke:'Revoke', keyExpires:'Expires', remaining:'uses remaining', groupName:'Group name', addGroup:'Add group', save:'Save', delete:'Delete', members:'Members', cidr:'IPv4 CIDR', available:'addresses available', offline:'Offline', online:'Online', relay:'Relay', unavailable:'Runtime data unavailable', incomplete:'Topology is incomplete or stale.', gateway:'Gateway', noNetwork:'Select a network.', empty:'No entries.', pending:'Pending', active:'Approved', revoked:'Revoked', expired:'Expired', conflict:'Conflict: the server state changed. Reload and try again.', links:'Links', generated:'Generated', createNetwork:'All networks', duration:'Validity (seconds)', uses:'Maximum uses', defaultGroups:'Default groups', approvalGroups:'Approval groups', noAccess:'Central management is unavailable.', reload:'Reload', keyRevoked:'Revoked', unknown:'Unknown', error:'Request failed' };
const cn: typeof en = { title:'管理', intro:'注册、分组、地址、拓扑和审计', devices:'设备', groups:'分组', ipam:'IP 地址管理', topology:'拓扑', audit:'审计事件', network:'网络', refresh:'刷新', createKey:'创建注册密钥', oneTime:'请立即复制此命令，之后不会再次显示。', copy:'复制', dismiss:'关闭', approve:'批准', revoke:'撤销', keyExpires:'到期时间', remaining:'次可用', groupName:'分组名称', addGroup:'添加分组', save:'保存', delete:'删除', members:'成员', cidr:'IPv4 网段', available:'个地址可用', offline:'离线', online:'在线', relay:'中继', unavailable:'运行状态不可用', incomplete:'拓扑不完整或已过期。', gateway:'网关', noNetwork:'请选择网络。', empty:'暂无记录。', pending:'待批准', active:'已批准', revoked:'已撤销', expired:'已过期', conflict:'冲突：服务器状态已更改。请重新加载后重试。', links:'连接', generated:'生成时间', createNetwork:'所有网络', duration:'有效期（秒）', uses:'最大使用次数', defaultGroups:'默认分组', approvalGroups:'批准分组', noAccess:'集中管理不可用。', reload:'重新加载', keyRevoked:'已撤销', unknown:'未知', error:'请求失败' };
const text = computed(() => locale.value === 'cn' ? cn : en);
const active = ref<'devices'|'groups'|'ipam'|'topology'|'audit'>('devices');
const networks = ref<CentralNetworkSummary[]>([]);
const networkId = ref<string | null>(null);
const devices = ref<ManagedDevice[]>([]);
const keys = ref<EnrollmentKey[]>([]);
const groups = ref<NetworkGroup[]>([]);
const members = ref<CentralNetworkMember[]>([]);
const ipam = ref<IpamInfo>();
const topology = ref<TopologyInfo>();
const events = ref<AuditEvent[]>([]);
const cidr = ref('');
const newGroup = ref('');
const selectedGroups = ref<string[]>([]);
const expires = ref(86400);
const uses = ref(1);
const oneTimeCommand = ref('');
const loading = ref(false);
const error = ref('');
const conflict = ref(false);
const now = ref(Date.now());
const groupBaseline = ref('[]');
const cidrBaseline = ref('');
const topologyUnavailable = ref(false);
const issuingCommand = ref(false);
let requestId = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const stale = computed(() => {
    if (!topology.value) return false;
    const generated = Date.parse(topology.value.generated_at);
    return !Number.isFinite(generated) || now.value - generated > 30_000;
});
const tabs = computed(() => (['devices','groups','ipam','topology','audit'] as const).map(key => ({ key, label:text.value[key] })));
const networkOptions = computed(() => networks.value.map(n => ({ label:n.display_name, value:n.network_id })));
const groupOptions = computed(() => groups.value.map(g => ({ label:g.name, value:g.name })));
const memberOptions = computed(() => members.value.map(m => ({ label:m.hostname_override || m.alias || m.hostname || m.device_id, value:m.member_id })));
const status = (value: string) => ({ pending:text.value.pending, active:text.value.active, approved:text.value.active, revoked:text.value.revoked, expired:text.value.expired, offline:text.value.offline } as Record<string,string>)[value] ?? value;
const date = (seconds: number) => new Date(seconds * 1000).toLocaleString();
const failed = (e: any) => { conflict.value = e?.response?.status === 409; error.value = conflict.value ? text.value.conflict : e?.response?.data?.message ?? text.value.error; };
const load = async (force = false, background = false) => {
    const id = ++requestId;
    const tab = active.value;
    const network = networkId.value;
    if (!background) { loading.value = true; error.value = ''; conflict.value = false; }
    try {
        if (tab === 'devices') {
            const [nextDevices, nextKeys, nextGroups] = await Promise.all([props.api.list_managed_devices(), props.api.list_enrollment_keys(), network ? props.api.list_network_groups(network) : Promise.resolve([])]);
            if (id !== requestId) return;
            devices.value = nextDevices; keys.value = nextKeys;
            if (force || JSON.stringify(groups.value) === groupBaseline.value) {
                groups.value = nextGroups; groupBaseline.value = JSON.stringify(nextGroups);
            }
        } else if (tab === 'audit') {
            const next = await props.api.list_audit_events();
            if (id === requestId) events.value = next;
        } else if (!network) {
            groups.value = []; members.value = []; ipam.value = undefined; topology.value = undefined;
        } else if (tab === 'groups') {
            const [nextGroups, nextMembers] = await Promise.all([props.api.list_network_groups(network), props.api.list_network_members(network).then(r => r.members)]);
            if (id !== requestId) return;
            members.value = nextMembers;
            if (force || JSON.stringify(groups.value) === groupBaseline.value) {
                groups.value = nextGroups; groupBaseline.value = JSON.stringify(nextGroups);
            }
        } else if (tab === 'ipam') {
            const next = await props.api.get_network_ipam(network);
            if (id !== requestId) return;
            ipam.value = next;
            if (force || cidr.value === cidrBaseline.value) cidr.value = cidrBaseline.value = next.cidr ?? '';
        } else {
            const next = await props.api.get_network_topology(network);
            if (id !== requestId) return;
            topology.value = next; topologyUnavailable.value = false; now.value = Date.now();
        }
    } catch (e) {
        if (id !== requestId) return;
        if (tab === 'topology') topologyUnavailable.value = true;
        failed(e);
    } finally { if (id === requestId) loading.value = false; }
};
const changeNetwork = () => {
    selectedGroups.value = []; groups.value = []; groupBaseline.value = '[]'; members.value = [];
    cidr.value = ''; cidrBaseline.value = ''; ipam.value = undefined; topology.value = undefined; topologyUnavailable.value = false;
    load(true);
};
const createKey = async () => { if (oneTimeCommand.value || issuingCommand.value) return; issuingCommand.value = true; try { const key = await props.api.create_enrollment_key({ network_id: networkId.value || undefined, expires_in_seconds: expires.value, max_uses: uses.value, default_groups: selectedGroups.value }); oneTimeCommand.value = key.command; await load(); } catch(e) { failed(e); } finally { issuingCommand.value = false; } };
const approve = async (device: ManagedDevice) => { if (oneTimeCommand.value || issuingCommand.value) return; issuingCommand.value = true; try { const result = await props.api.approve_device(device.machine_id, selectedGroups.value); if (result.command) oneTimeCommand.value = result.command; await load(); } catch(e) { failed(e); } finally { issuingCommand.value = false; } };
const revoke = async (device: ManagedDevice) => { try { await props.api.revoke_device(device.machine_id); await load(); } catch(e) { failed(e); } };
const revokeKey = async (key: EnrollmentKey) => { try { await props.api.revoke_enrollment_key(key.id); await load(); } catch(e) { failed(e); } };
const rotate = async (device: ManagedDevice) => { if (oneTimeCommand.value || issuingCommand.value) return; issuingCommand.value = true; try { oneTimeCommand.value = (await props.api.rotate_device_token(device.machine_id)).command; } catch(e) { failed(e); } finally { issuingCommand.value = false; } };
const persistGroups = async (next: NetworkGroup[]) => { if (!networkId.value) return; try { groups.value = await props.api.update_network_groups(networkId.value, next); groupBaseline.value = JSON.stringify(groups.value); error.value = ''; conflict.value = false; } catch(e) { failed(e); } };
const addGroup = async () => { if (!newGroup.value.trim()) return; await persistGroups([...groups.value, { id:uuidv4(), name:newGroup.value.trim(), member_ids:[] }]); if (!error.value) newGroup.value = ''; };
const saveIpam = async () => { if (!networkId.value) return; try { ipam.value = await props.api.update_network_ipam(networkId.value, cidr.value.trim() || null); cidr.value = cidrBaseline.value = ipam.value.cidr ?? ''; error.value = ''; conflict.value = false; } catch(e) { failed(e); } };
const copyCommand = async () => { try { await navigator.clipboard.writeText(oneTimeCommand.value); oneTimeCommand.value = ''; } catch(e) { failed(e); } };
onMounted(async () => { timer = setInterval(() => { now.value = Date.now(); if (!loading.value && !conflict.value) void load(false, true); }, 10_000); try { networks.value = await props.api.list_networks(); await load(); } catch(e) { failed(e); } });
onUnmounted(() => { ++requestId; if (timer) clearInterval(timer); oneTimeCommand.value = ''; });
</script>

<template>
<div class="console-page">
    <header class="page-heading"><div><h1>{{ text.title }}</h1><p class="muted">{{ text.intro }}</p></div><Button icon="pi pi-refresh" text :loading="loading" :aria-label="text.refresh" @click="load()" /></header>
    <Message v-if="error" severity="warn" :closable="false"><span>{{ error }}</span> <Button v-if="conflict" :label="text.reload" text @click="load(true)" /></Message>
    <div class="flex flex-wrap gap-2"><Button v-for="tab in tabs" :key="tab.key" :label="tab.label" :outlined="active !== tab.key" @click="active = tab.key; load()" /></div>
    <section class="console-panel p-5 flex flex-col gap-4">
        <div v-if="active !== 'audit'" class="flex flex-wrap items-center gap-2"><label for="management-network">{{ text.network }}</label><Select inputId="management-network" :aria-label="text.network" v-model="networkId" :options="networkOptions" optionLabel="label" optionValue="value" :placeholder="text.createNetwork" showClear @update:model-value="changeNetwork" /></div>
        <Message v-if="oneTimeCommand" severity="success" :closable="false">{{ text.oneTime }} <code>{{ oneTimeCommand }}</code> <Button :label="text.copy" text @click="copyCommand" /> <Button :label="text.dismiss" text @click="oneTimeCommand = ''" /></Message>
        <template v-if="active === 'devices'">
            <div class="flex flex-wrap gap-2 items-center"><label>{{ text.duration }} <input v-model.number="expires" type="number" min="1" /></label><label>{{ text.uses }} <input v-model.number="uses" type="number" min="1" /></label><MultiSelect v-if="networkId" v-model="selectedGroups" :options="groupOptions" optionLabel="label" optionValue="value" :placeholder="text.defaultGroups" /><Button :label="text.createKey" :disabled="expires < 1 || uses < 1 || !!oneTimeCommand" @click="createKey" /></div>
            <div v-for="device in devices" :key="device.machine_id" class="flex flex-wrap justify-between items-center gap-2 border-b py-2"><span>{{ device.hostname || device.machine_id }} <Tag :value="status(device.status)" /></span><span class="flex gap-2"><Button v-if="device.status === 'pending'" :label="text.approve" :disabled="!!oneTimeCommand" size="small" @click="approve(device)" /><Button v-if="device.status === 'active'" :label="locale === 'cn' ? '轮换令牌' : 'Rotate token'" :disabled="!!oneTimeCommand" size="small" text @click="rotate(device)" /><Button v-if="device.status !== 'revoked'" :label="text.revoke" severity="danger" text size="small" @click="revoke(device)" /></span></div>
            <div v-for="key in keys" :key="key.id" class="flex flex-wrap items-center gap-2">{{ text.keyExpires }} {{ date(key.expires_at) }} · {{ key.remaining_uses }} {{ text.remaining }} <Button :label="text.revoke" text severity="danger" size="small" @click="revokeKey(key)" /></div>
        </template>
        <template v-else-if="active === 'groups'"><p v-if="!networkId">{{ text.noNetwork }}</p><template v-else><div class="flex gap-2"><InputText v-model="newGroup" :placeholder="text.groupName" /><Button :label="text.addGroup" @click="addGroup" /></div><div v-for="group in groups" :key="group.id" class="flex flex-wrap gap-2 items-center"><strong>{{ group.name }}</strong><MultiSelect v-model="group.member_ids" :options="memberOptions" optionLabel="label" optionValue="value" :placeholder="text.members" /><Button :label="text.save" @click="persistGroups(groups)" /><Button :label="text.delete" severity="danger" text @click="persistGroups(groups.filter(g => g.id !== group.id))" /></div><p v-if="!groups.length">{{ text.empty }}</p></template></template>
        <template v-else-if="active === 'ipam'"><p v-if="!networkId">{{ text.noNetwork }}</p><template v-else><div class="flex gap-2"><InputText v-model="cidr" :placeholder="text.cidr" /><Button :label="text.save" @click="saveIpam" /></div><p v-if="ipam">{{ ipam.available_count }} {{ text.available }}</p><div v-for="allocation in ipam?.allocations" :key="allocation.member_id">{{ allocation.member_id }} · {{ allocation.address }} · {{ allocation.source }} · {{ status(allocation.status) }}</div></template></template>
        <template v-else-if="active === 'topology'"><p v-if="!networkId">{{ text.noNetwork }}</p><template v-else><Message v-if="topologyUnavailable" severity="warn">{{ text.unavailable }}</Message><template v-if="topology"><Message v-if="topology.incomplete || stale" severity="warn">{{ text.incomplete }}</Message><p>{{ text.generated }} {{ topology.generated_at }} · {{ topology.revision }}</p><p>{{ text.gateway }}: {{ topology.gateway.configured ? (topology.gateway.online ? text.online : text.offline) : text.unavailable }}</p><div v-for="node in topology.nodes" :key="node.member_id">{{ node.hostname || node.device_id }} · {{ node.virtual_ipv4 || '—' }} <Tag :value="!node.online ? text.offline : !node.runtime_available ? text.unavailable : node.relay === null ? text.unknown : node.relay ? text.relay : text.online" /></div><h2>{{ text.links }}</h2><div v-for="link in topology.links" :key="`${link.source_member_id}-${link.target_member_id}-${link.kind}`">{{ link.source_member_id }} → {{ link.target_member_id }} · {{ link.kind }}<template v-if="link.transport"> · {{ link.transport }}</template> · {{ link.latency_ms == null ? text.unavailable : `${link.latency_ms} ms` }}</div></template></template></template>
        <template v-else><div v-for="event in events" :key="event.id" class="border-b py-2">{{ event.event_type }} · {{ event.target_type }} {{ event.target_id }} · {{ date(event.created_at) }}</div><p v-if="!events.length">{{ text.empty }}</p></template>
    </section>
</div>
</template>
