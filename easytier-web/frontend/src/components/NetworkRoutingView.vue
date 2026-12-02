<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import {
    Button,
    Column,
    DataTable,
    Dialog,
    InputText,
    Message,
    ProgressBar,
    Select,
    Skeleton,
    Tab,
    TabList,
    TabPanel,
    TabPanels,
    Tabs,
    Tag,
    Textarea,
    useToast,
} from 'primevue';
import ApiClient, {
    type CentralNetworkDetail,
    type CentralNetworkMember,
    type IpamInfo,
    type NetworkRelaysInfo,
    type TransportProfile,
} from '../modules/api';
import { useActiveNetwork } from '../modules/active-network';
import { normalizeVirtualSubnet } from '../modules/virtual-subnet';

const props = defineProps<{ api: ApiClient; centralEnabled?: boolean }>();
const router = useRouter();
const toast = useToast();
const { t } = useI18n();

const { activeNetworkId, networks, networksLoaded, refreshNetworks } =
    useActiveNetwork(props.api, () => props.centralEnabled !== false);

const activeTab = ref('routes');
const loading = ref(false);
const networkDetail = ref<CentralNetworkDetail | undefined>(undefined);
const members = ref<CentralNetworkMember[]>([]);
const ipam = ref<IpamInfo | undefined>(undefined);
const relays = ref<NetworkRelaysInfo | undefined>(undefined);
const loadError = ref('');

// IPAM form
const cidrInput = ref('');
const cidrBaseline = ref('');
const savingIpam = ref(false);
const ipamConflict = ref(false);
const ipamError = ref('');

// Transport profile form
const selectedProfile = ref<TransportProfile>('balanced');
const savingProfile = ref(false);
const profileError = ref('');

let requestId = 0;

const loadData = async (forceIpam = false) => {
    const id = ++requestId;
    loading.value = true;
    loadError.value = '';
    ipamConflict.value = false;
    ipamError.value = '';
    profileError.value = '';

    try {
        await refreshNetworks();
        if (id !== requestId) return;
        const netId = activeNetworkId.value;
        if (!netId) {
            networkDetail.value = undefined;
            members.value = [];
            ipam.value = undefined;
            relays.value = undefined;
            return;
        }

        const [detailRes, membersRes, ipamRes, relaysRes] = await Promise.allSettled([
            props.api.get_network(netId),
            props.api.list_network_members(netId),
            props.api.get_network_ipam(netId),
            props.api.get_network_relays(netId),
        ]);

        if (id !== requestId) return;

        if (detailRes.status === 'fulfilled') {
            networkDetail.value = detailRes.value;
            selectedProfile.value = detailRes.value.transport_profile ?? 'balanced';
        }
        if (membersRes.status === 'fulfilled') {
            members.value = membersRes.value.members ?? [];
        }
        if (ipamRes.status === 'fulfilled') {
            ipam.value = ipamRes.value;
            if (forceIpam || cidrInput.value === cidrBaseline.value) {
                cidrInput.value = cidrBaseline.value = ipamRes.value.cidr ?? '';
            }
        }
        if (relaysRes.status === 'fulfilled') {
            relays.value = relaysRes.value;
        }

        const rejected = [detailRes, membersRes, ipamRes, relaysRes].find(r => r.status === 'rejected') as
            | PromiseRejectedResult
            | undefined;
        if (rejected) {
            loadError.value = rejected.reason?.response?.data?.message ?? t('web.console.load_failed');
        }
    } finally {
        if (id === requestId) loading.value = false;
    }
};

watch(activeNetworkId, () => {
    cidrInput.value = '';
    cidrBaseline.value = '';
    void loadData(true);
});

onMounted(() => {
    void loadData(true);
});

const memberName = (m: CentralNetworkMember) =>
    m.hostname_override || m.alias || m.hostname || m.device_id.slice(0, 8);

const memberById = computed(() => {
    const map = new Map<string, CentralNetworkMember>();
    for (const m of members.value) {
        map.set(m.member_id, m);
    }
    return map;
});

// --- Routes Tab ---
interface RouteRow {
    key: string;
    cidr: string;
    member: CentralNetworkMember;
}

const routeRows = computed<RouteRow[]>(() => {
    const rows: RouteRow[] = [];
    for (const member of members.value) {
        for (const cidr of member.proxy_cidrs ?? []) {
            rows.push({
                key: `${member.member_id}:${cidr}`,
                cidr,
                member,
            });
        }
    }
    return rows;
});

const routeDialogVisible = ref(false);
const routeMemberId = ref<string | null>(null);
const routeCidrsText = ref('');
const savingRoute = ref(false);
const routeError = ref('');

const memberOptions = computed(() =>
    members.value.map(m => ({ label: memberName(m), value: m.member_id })),
);

const openAddRoute = () => {
    routeMemberId.value = members.value[0]?.member_id ?? null;
    const existing = members.value[0]?.proxy_cidrs ?? [];
    routeCidrsText.value = existing.join('\n');
    routeError.value = '';
    routeDialogVisible.value = true;
};

const openEditMemberRoutes = (member: CentralNetworkMember) => {
    routeMemberId.value = member.member_id;
    routeCidrsText.value = (member.proxy_cidrs ?? []).join('\n');
    routeError.value = '';
    routeDialogVisible.value = true;
};

watch(routeMemberId, (mId) => {
    if (!routeDialogVisible.value || !mId) return;
    const m = memberById.value.get(mId);
    if (m) routeCidrsText.value = (m.proxy_cidrs ?? []).join('\n');
});

const toNetworkCidr = (raw: string): string | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.includes('/')) {
        const [addr, prefixStr] = trimmed.split('/');
        const prefix = Number(prefixStr);
        const ip = addr.split('.').map(Number);
        if (ip.length !== 4 || ip.some(o => Number.isNaN(o) || o < 0 || o > 255)
            || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
            return null;
        }
        const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
        const ipNum = ((ip[0] << 24) | (ip[1] << 16) | (ip[2] << 8) | ip[3]) >>> 0;
        const network = (ipNum & mask) >>> 0;
        return [24, 16, 8, 0].map(shift => (network >> shift) & 0xff).join('.') + '/' + prefix;
    }
    const ip = trimmed.split('.').map(Number);
    if (ip.length !== 4 || ip.some(o => !Number.isInteger(o) || o < 0 || o > 255)) {
        return null;
    }
    return `${ip[0]}.${ip[1]}.${ip[2]}.0/24`;
};

const saveMemberRoutes = async () => {
    if (!activeNetworkId.value || !routeMemberId.value) return;
    const member = memberById.value.get(routeMemberId.value);
    if (!member) return;

    const rawEntries = routeCidrsText.value
        .split(/[\n,]+/)
        .map(s => s.trim())
        .filter(Boolean);

    const parsed: string[] = [];
    for (const entry of rawEntries) {
        const normalized = toNetworkCidr(entry);
        if (!normalized) {
            routeError.value = t('web.network_detail.proxy_cidr_invalid');
            return;
        }
        if (!parsed.includes(normalized)) parsed.push(normalized);
    }

    savingRoute.value = true;
    routeError.value = '';
    try {
        await props.api.update_network_member(activeNetworkId.value, member.device_id, {
            proxy_cidrs: parsed,
        });
        routeDialogVisible.value = false;
        await loadData(false);
        toast.add({ severity: 'success', summary: t('web.device_management.config_saved'), life: 2000 });
    } catch (e: any) {
        routeError.value = e?.response?.data?.message ?? String(e);
    } finally {
        savingRoute.value = false;
    }
};

// --- IPAM Tab ---
const assignedCount = computed(() =>
    (ipam.value?.allocations ?? []).filter(a => a.status === 'assigned').length,
);

const ipamUtilizationPercent = computed(() => {
    const avail = ipam.value?.available_count ?? 0;
    const total = assignedCount.value + avail;
    if (total <= 0) return 0;
    return Math.min(100, Math.round((assignedCount.value / total) * 100));
});

const saveIpam = async () => {
    if (!activeNetworkId.value) return;
    savingIpam.value = true;
    ipamConflict.value = false;
    ipamError.value = '';
    try {
        const normalized = normalizeVirtualSubnet(cidrInput.value) || null;
        ipam.value = await props.api.update_network_ipam(activeNetworkId.value, normalized);
        cidrInput.value = cidrBaseline.value = ipam.value.cidr ?? '';
        toast.add({ severity: 'success', summary: t('web.device_management.config_saved'), life: 2000 });
    } catch (e: any) {
        if (e?.response?.status === 409) {
            ipamConflict.value = true;
            ipamError.value = t('web.nb.conflict_reload');
        } else {
            ipamError.value = e?.response?.data?.message ?? t('web.console.load_failed');
        }
    } finally {
        savingIpam.value = false;
    }
};

// --- Relays & Transport Tab ---
const transportProfiles = computed<Array<{ value: TransportProfile; label: string; desc: string }>>(() => [
    { value: 'balanced', label: t('web.nb.profile_balanced'), desc: t('web.nb.profile_balanced_desc') },
    { value: 'tcp_first', label: t('web.nb.profile_tcp_first'), desc: t('web.nb.profile_tcp_first_desc') },
    { value: 'websocket_only', label: t('web.nb.profile_websocket_only'), desc: t('web.nb.profile_websocket_only_desc') },
    { value: 'relay_only', label: t('web.nb.profile_relay_only'), desc: t('web.nb.profile_relay_only_desc') },
]);

const hasWebsocketUrl = computed(() => {
    const urls = [
        ...(relays.value?.peer_urls ?? []),
        ...(relays.value?.gateway ? [relays.value.gateway] : []),
        ...(networkDetail.value?.peer_urls ?? []),
        ...(networkDetail.value?.public_server_url ? [networkDetail.value.public_server_url] : []),
    ];
    return urls.some(u => u.startsWith('ws://') || u.startsWith('wss://'));
});

const saveTransportProfile = async () => {
    if (!activeNetworkId.value || !networkDetail.value) return;
    savingProfile.value = true;
    profileError.value = '';
    try {
        const updated = await props.api.update_network(activeNetworkId.value, {
            display_name: networkDetail.value.display_name,
            network_name: null,
            networking_method: networkDetail.value.networking_method,
            public_server_url: networkDetail.value.public_server_url ?? null,
            peer_urls: networkDetail.value.peer_urls ?? [],
            virtual_cidr: networkDetail.value.virtual_cidr ?? null,
            secure_mode: networkDetail.value.secure_mode,
            transport_profile: selectedProfile.value,
        });
        networkDetail.value = updated;
        selectedProfile.value = updated.transport_profile ?? selectedProfile.value;
        toast.add({ severity: 'success', summary: t('web.nb.profile_saved'), life: 2000 });
    } catch (e: any) {
        profileError.value = e?.response?.data?.message ?? t('web.console.load_failed');
    } finally {
        savingProfile.value = false;
    }
};
</script>

<template>
    <div class="console-page">
        <header class="page-heading">
            <div>
                <h1>{{ t('web.nb.routing_title') }}</h1>
                <p class="page-description">{{ t('web.nb.routing_desc') }}</p>
            </div>
            <Button icon="pi pi-refresh" text severity="secondary" :aria-label="t('web.console.refresh')" :loading="loading" @click="loadData(false)" />
        </header>

        <Message v-if="loadError" severity="warn" :closable="false">{{ loadError }}</Message>

        <section v-if="networksLoaded && networks.length === 0" class="console-panel console-empty-state">
            <i class="pi pi-globe" aria-hidden="true"></i>
            <h2>{{ t('web.nb.no_networks') }}</h2>
            <p>{{ t('web.console.networks_empty_hint') }}</p>
            <Button icon="pi pi-plus" :label="t('web.nb.create_network_cta')" @click="router.push({ name: 'networkList' })" />
        </section>

        <section v-else-if="activeNetworkId" class="console-panel">
            <Tabs v-model:value="activeTab" class="network-tabs">
                <TabList>
                    <Tab value="routes">{{ t('web.nb.tab_routes') }}</Tab>
                    <Tab value="ipam">{{ t('web.nb.tab_ipam') }}</Tab>
                    <Tab value="relays">{{ t('web.nb.tab_relays_transport') }}</Tab>
                </TabList>
                <TabPanels>
                    <!-- Routes Tab -->
                    <TabPanel value="routes">
                        <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
                            <span class="table-count">{{ t('web.nb.routes_count', { count: routeRows.length }) }}</span>
                            <Button icon="pi pi-plus" :label="t('web.nb.add_route')" size="small" :disabled="members.length === 0" @click="openAddRoute" />
                        </div>

                        <div v-if="loading && members.length === 0" class="loading-rows">
                            <Skeleton v-for="i in 3" :key="i" height="2rem" />
                        </div>
                        <div v-else-if="routeRows.length === 0" class="console-empty-state">
                            <i class="pi pi-directions" aria-hidden="true"></i>
                            <h2>{{ t('web.nb.routes_empty') }}</h2>
                            <p>{{ t('web.nb.routes_empty_hint') }}</p>
                            <Button v-if="members.length > 0" icon="pi pi-plus" :label="t('web.nb.add_route')" @click="openAddRoute" />
                        </div>
                        <template v-else>
                            <DataTable :value="routeRows" dataKey="key" class="console-table desktop-list" size="small" scrollable>
                                <Column :header="t('web.nb.subnet_cidr')">
                                    <template #body="{ data }"><span class="mono-value font-medium">{{ data.cidr }}</span></template>
                                </Column>
                                <Column :header="t('web.nb.routing_peer')">
                                    <template #body="{ data }">{{ memberName(data.member) }}</template>
                                </Column>
                                <Column :header="t('web.nb.peer_status')">
                                    <template #body="{ data }">
                                        <span class="nb-pill" :class="data.member.online ? 'nb-pill--emerald' : 'nb-pill--muted'">
                                            {{ data.member.online ? t('web.device.online') : t('web.nb.offline') }}
                                        </span>
                                    </template>
                                </Column>
                                <Column :header="t('web.console.manage')" style="width: 9rem">
                                    <template #body="{ data }">
                                        <Button :label="t('web.nb.edit_routes')" text size="small" @click="openEditMemberRoutes(data.member)" />
                                    </template>
                                </Column>
                            </DataTable>

                            <div class="mobile-list">
                                <article v-for="row in routeRows" :key="row.key" class="mobile-list-item">
                                    <div class="flex items-center justify-between gap-2">
                                        <span class="mono-value font-medium">{{ row.cidr }}</span>
                                        <span class="nb-pill" :class="row.member.online ? 'nb-pill--emerald' : 'nb-pill--muted'">
                                            {{ row.member.online ? t('web.device.online') : t('web.nb.offline') }}
                                        </span>
                                    </div>
                                    <div class="flex items-center justify-between gap-2 mt-2 text-xs muted">
                                        <span>{{ memberName(row.member) }}</span>
                                        <Button :label="t('web.nb.edit_routes')" text size="small" @click="openEditMemberRoutes(row.member)" />
                                    </div>
                                </article>
                            </div>
                        </template>
                    </TabPanel>

                    <!-- IPAM Tab -->
                    <TabPanel value="ipam">
                        <div class="flex flex-col gap-5">
                            <Message v-if="ipamError" severity="warn" :closable="false">
                                <span>{{ ipamError }}</span>
                                <Button v-if="ipamConflict" :label="t('web.nb.reload')" text size="small" @click="loadData(true)" />
                            </Message>

                            <div class="flex flex-wrap items-end gap-3">
                                <div class="flex flex-col gap-1 min-w-[16rem] flex-1 max-w-md">
                                    <label for="routing-ipam-cidr" class="text-xs font-medium muted">{{ t('web.nb.ipam_cidr_label') }}</label>
                                    <InputText id="routing-ipam-cidr" v-model="cidrInput"
                                        :placeholder="t('web.network_list.virtual_cidr_placeholder')" />
                                </div>
                                <Button icon="pi pi-check" :label="t('web.common.save')" :loading="savingIpam" @click="saveIpam" />
                            </div>

                            <div v-if="ipam" class="console-panel p-4 flex flex-col gap-3">
                                <div class="flex flex-wrap items-center justify-between gap-3">
                                    <div class="flex flex-wrap items-center gap-4 text-sm">
                                        <span><strong>{{ ipam.available_count }}</strong> <span class="muted">{{ t('web.nb.ipam_available') }}</span></span>
                                        <span><strong>{{ assignedCount }}</strong> <span class="muted">{{ t('web.nb.ipam_allocated') }}</span></span>
                                    </div>
                                    <span class="mono-value text-xs muted">{{ t('web.nb.ipam_utilization') }}: {{ ipamUtilizationPercent }}%</span>
                                </div>
                                <ProgressBar :value="ipamUtilizationPercent" :showValue="false" style="height: 8px" />
                            </div>

                            <div v-if="!ipam || ipam.allocations.length === 0" class="console-empty-state">
                                <i class="pi pi-sitemap" aria-hidden="true"></i>
                                <h2>{{ t('web.nb.ipam_empty') }}</h2>
                            </div>
                            <template v-else>
                                <DataTable :value="ipam.allocations" dataKey="member_id" class="console-table desktop-list" size="small" scrollable>
                                    <Column :header="t('web.nb.peers')">
                                        <template #body="{ data }">
                                            <div class="flex flex-col">
                                                <span class="font-medium">{{ memberById.get(data.member_id) ? memberName(memberById.get(data.member_id)!) : data.member_id.slice(0, 8) }}</span>
                                                <span class="mono-value muted text-xs">{{ data.member_id }}</span>
                                            </div>
                                        </template>
                                    </Column>
                                    <Column :header="t('virtual_ipv4')">
                                        <template #body="{ data }"><span class="mono-value">{{ data.address || '—' }}</span></template>
                                    </Column>
                                    <Column :header="t('web.nb.ipam_source')">
                                        <template #body="{ data }">
                                            <span class="nb-pill">{{ data.source === 'explicit' ? t('web.nb.ipam_explicit') : t('web.nb.ipam_auto') }}</span>
                                        </template>
                                    </Column>
                                    <Column :header="t('web.nb.ipam_status')">
                                        <template #body="{ data }">
                                            <Tag :value="data.status === 'assigned' ? t('web.nb.ipam_assigned') : t('web.nb.ipam_unassigned')"
                                                :severity="data.status === 'assigned' ? 'success' : 'secondary'" />
                                        </template>
                                    </Column>
                                </DataTable>

                                <div class="mobile-list">
                                    <article v-for="alloc in ipam.allocations" :key="alloc.member_id" class="mobile-list-item">
                                        <div class="flex items-center justify-between gap-2">
                                            <span class="font-medium">{{ memberById.get(alloc.member_id) ? memberName(memberById.get(alloc.member_id)!) : alloc.member_id.slice(0, 8) }}</span>
                                            <span class="mono-value">{{ alloc.address || '—' }}</span>
                                        </div>
                                        <div class="flex items-center justify-between gap-2 mt-1 text-xs muted">
                                            <span>{{ alloc.source === 'explicit' ? t('web.nb.ipam_explicit') : t('web.nb.ipam_auto') }}</span>
                                            <span>{{ alloc.status === 'assigned' ? t('web.nb.ipam_assigned') : t('web.nb.ipam_unassigned') }}</span>
                                        </div>
                                    </article>
                                </div>
                            </template>
                        </div>
                    </TabPanel>

                    <!-- Relays & Transport Tab -->
                    <TabPanel value="relays">
                        <div class="flex flex-col gap-6">
                            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div class="console-panel p-4 flex flex-col gap-2">
                                    <div class="text-xs font-semibold uppercase tracking-wide muted">{{ t('web.nb.gateway_status') }}</div>
                                    <div class="flex items-center justify-between gap-2">
                                        <span class="mono-value text-sm">{{ relays?.gateway || '—' }}</span>
                                        <span class="nb-pill" :class="relays?.relay_data ? 'nb-pill--emerald' : 'nb-pill--muted'">
                                            {{ relays?.relay_data ? t('web.nb.relay_data_enabled') : t('web.nb.relay_data_disabled') }}
                                        </span>
                                    </div>
                                </div>

                                <div class="console-panel p-4 flex flex-col gap-2">
                                    <div class="text-xs font-semibold uppercase tracking-wide muted">{{ t('web.nb.relay_urls') }}</div>
                                    <div v-if="relays?.peer_urls?.length" class="flex flex-wrap gap-1.5">
                                        <span v-for="url in relays.peer_urls" :key="url" class="nb-pill mono-value">{{ url }}</span>
                                    </div>
                                    <div v-else class="text-xs muted">{{ t('web.nb.no_relay_urls') }}</div>
                                </div>
                            </div>

                            <div class="flex flex-col gap-3">
                                <div class="text-sm font-semibold">{{ t('web.nb.transport_profile') }}</div>
                                <Message v-if="selectedProfile === 'websocket_only' && !hasWebsocketUrl" severity="warn" :closable="false">
                                    {{ t('web.nb.transport_ws_warning') }}
                                </Message>
                                <Message v-if="profileError" severity="error" :closable="false">{{ profileError }}</Message>

                                <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                                    <button
                                        v-for="item in transportProfiles"
                                        :key="item.value"
                                        type="button"
                                        class="transport-card"
                                        :class="{ 'is-selected': selectedProfile === item.value }"
                                        :data-profile="item.value"
                                        @click="selectedProfile = item.value"
                                    >
                                        <div class="flex items-center justify-between gap-2">
                                            <span class="font-semibold text-sm">{{ item.label }}</span>
                                            <i v-if="selectedProfile === item.value" class="pi pi-check-circle text-emerald-400" aria-hidden="true"></i>
                                        </div>
                                        <p class="text-xs muted mt-1 m-0 text-left">{{ item.desc }}</p>
                                    </button>
                                </div>

                                <div class="flex justify-end">
                                    <Button icon="pi pi-check" :label="t('web.nb.save_profile')" :loading="savingProfile" @click="saveTransportProfile" />
                                </div>
                            </div>
                        </div>
                    </TabPanel>
                </TabPanels>
            </Tabs>
        </section>

        <!-- Edit / Add Subnet Routes Dialog -->
        <Dialog v-model:visible="routeDialogVisible" modal class="console-dialog" :header="t('web.nb.edit_routes')" :style="{ width: '30rem' }">
            <div class="flex flex-col gap-3">
                <Message v-if="routeError" severity="error" :closable="false">{{ routeError }}</Message>
                <div class="flex flex-col gap-1">
                    <label class="text-xs font-medium muted">{{ t('web.nb.select_member') }}</label>
                    <Select v-model="routeMemberId" :options="memberOptions" optionLabel="label" optionValue="value" />
                </div>
                <div class="flex flex-col gap-1">
                    <label for="routing-cidrs-textarea" class="text-xs font-medium muted">{{ t('web.nb.cidr_input_label') }}</label>
                    <Textarea id="routing-cidrs-textarea" v-model="routeCidrsText" rows="4"
                        :placeholder="t('web.network_detail.proxy_cidr_placeholder')" />
                </div>
            </div>
            <template #footer>
                <Button :label="t('web.common.cancel')" text severity="secondary" @click="routeDialogVisible = false" />
                <Button :label="t('web.common.save')" icon="pi pi-check" :loading="savingRoute" :disabled="!routeMemberId" @click="saveMemberRoutes" />
            </template>
        </Dialog>
    </div>
</template>

<style scoped>
.transport-card {
    padding: 14px 16px;
    border-radius: 9px;
    background: var(--console-ground);
    border: 1px solid var(--console-border);
    text-align: left;
    cursor: pointer;
    transition: border-color 0.15s, background-color 0.15s;
}

.transport-card:hover {
    border-color: var(--p-primary-color);
}

.transport-card.is-selected {
    border-color: var(--p-primary-color);
    background: var(--p-highlight-background);
}
</style>
