<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { Button, Column, DataTable, Drawer, InputText, Message, MultiSelect, Tag, useToast } from 'primevue';
import ApiClient, {
    type AclPolicy,
    type AclPolicyRule,
    type CentralNetworkMember,
    type GatewayInfo,
    type NetworkGroup,
    type NetworkRelaysInfo,
    type TopologyInfo,
} from '../modules/api';
import { useActiveNetwork } from '../modules/active-network';
import {
    buildGroupPolicyGraph,
    buildNetworksOverviewGraph,
    buildPeerTopologyGraph,
    type CanvasEdge,
    type CanvasNode,
    type CanvasNodeKind,
} from '../modules/control-center-graph';

const props = defineProps<{ api: ApiClient; centralEnabled?: boolean }>();
const router = useRouter();
const toast = useToast();
const { t } = useI18n();

const { activeNetworkId, activeNetwork, networks, networksLoaded, refreshNetworks, setActiveNetworkId } =
    useActiveNetwork(props.api, () => props.centralEnabled !== false);

type Perspective = 'peer' | 'group' | 'networks' | 'connections';
const perspective = ref<Perspective>('group');
const search = ref('');

const members = ref<CentralNetworkMember[]>([]);
const groups = ref<NetworkGroup[]>([]);
const policy = ref<AclPolicy>({ default_action: 'allow', rules: [] });
const topology = ref<TopologyInfo | undefined>(undefined);
const topologyUnavailable = ref(false);
const relays = ref<NetworkRelaysInfo | undefined>(undefined);
const gatewayInfo = ref<GatewayInfo | undefined>(undefined);
const expandedGroupIds = ref<Set<string>>(new Set());
const loading = ref(false);
const now = ref(Date.now());

// Collapsible legend state (persisted, default open for newcomers)
const LEGEND_KEY = 'cc-legend-open';
const legendOpen = ref(localStorage.getItem(LEGEND_KEY) !== 'false');
const toggleLegend = () => {
    legendOpen.value = !legendOpen.value;
    localStorage.setItem(LEGEND_KEY, String(legendOpen.value));
};

// Hover state for bottom-center node type bar
const hoveredNodeId = ref<string | null>(null);

let requestId = 0;
let pollTimer: number | undefined;

const loadData = async (silent = false) => {
    const id = ++requestId;
    if (!silent) loading.value = true;

    try {
        await refreshNetworks();
        if (id !== requestId) return;

        const gwPromise = props.api.get_gateway_info().catch(() => ({ enabled: false, relay_data: false } as GatewayInfo));
        const netId = activeNetworkId.value;
        if (!netId) {
            gatewayInfo.value = await gwPromise;
            members.value = [];
            groups.value = [];
            policy.value = { default_action: 'allow', rules: [] };
            topology.value = undefined;
            relays.value = undefined;
            topologyUnavailable.value = true;
            return;
        }

        const [gwRes, membersRes, groupsRes, policyRes, topoRes, relaysRes] = await Promise.allSettled([
            gwPromise,
            props.api.list_network_members(netId),
            props.api.list_network_groups(netId),
            props.api.get_network_acl_policy(netId),
            props.api.get_network_topology(netId),
            props.api.get_network_relays(netId),
        ]);

        if (id !== requestId) return;

        if (gwRes.status === 'fulfilled') gatewayInfo.value = gwRes.value;
        if (membersRes.status === 'fulfilled') members.value = membersRes.value.members ?? [];
        if (groupsRes.status === 'fulfilled') groups.value = groupsRes.value ?? [];
        if (policyRes.status === 'fulfilled') policy.value = policyRes.value.policy;
        if (relaysRes.status === 'fulfilled') relays.value = relaysRes.value;
        if (topoRes.status === 'fulfilled') {
            topology.value = topoRes.value;
            topologyUnavailable.value = false;
        } else {
            topology.value = undefined;
            topologyUnavailable.value = true;
        }
        now.value = Date.now();
    } finally {
        if (id === requestId) loading.value = false;
    }
};

watch(activeNetworkId, () => {
    selectedNodeId.value = null;
    hoveredNodeId.value = null;
    inspectorVisible.value = false;
    expandedGroupIds.value = new Set();
    void loadData(false);
});

onMounted(() => {
    void loadData(false);
    pollTimer = window.setInterval(() => {
        now.value = Date.now();
        void loadData(true);
    }, 5000);
});

onUnmounted(() => {
    ++requestId;
    if (pollTimer) window.clearInterval(pollTimer);
});

const liveState = computed<'live' | 'stale' | 'unavailable'>(() => {
    if (topologyUnavailable.value || !topology.value) return 'unavailable';
    const generated = Date.parse(topology.value.generated_at);
    if (topology.value.incomplete || !Number.isFinite(generated) || now.value - generated > 30_000) {
        return 'stale';
    }
    return 'live';
});

const livePillLabel = computed(() => {
    if (liveState.value === 'live') return t('web.nb.live');
    if (liveState.value === 'stale') return t('web.nb.stale');
    return t('web.nb.unavailable');
});

const graph = computed(() => {
    if (perspective.value === 'networks') {
        return buildNetworksOverviewGraph({
            networks: networks.value,
            gatewayInfo: gatewayInfo.value,
            search: search.value,
        });
    }
    if (perspective.value === 'peer') {
        return buildPeerTopologyGraph({
            members: members.value,
            topology: topology.value,
            relays: relays.value,
            search: search.value,
        });
    }
    return buildGroupPolicyGraph({
        members: members.value,
        groups: groups.value,
        policy: policy.value,
        expandedGroupIds: expandedGroupIds.value,
        search: search.value,
    });
});

const isEmptyNetwork = computed(() =>
    perspective.value !== 'networks'
    && perspective.value !== 'connections'
    && Boolean(activeNetworkId.value)
    && members.value.length === 0
    && groups.value.length === 0
    && policy.value.rules.length === 0,
);

const toggleGroupExpand = (groupId: string) => {
    const next = new Set(expandedGroupIds.value);
    if (next.has(groupId)) next.delete(groupId);
    else next.add(groupId);
    expandedGroupIds.value = next;
};

const nodeIconClass = (kind: CanvasNodeKind): string => {
    switch (kind) {
        case 'group':
            return 'pi pi-folder';
        case 'peer':
            return 'pi pi-desktop';
        case 'policy':
            return 'pi pi-shield';
        case 'subnet':
            return 'pi pi-directions';
        case 'network':
            return 'pi pi-globe';
        case 'gateway':
        default:
            return 'pi pi-server';
    }
};

const nodeTypeLabel = (kind: CanvasNodeKind): string => {
    switch (kind) {
        case 'group':
            return t('web.nb.node_type_group');
        case 'peer':
            return t('web.nb.node_type_peer');
        case 'policy':
            return t('web.nb.node_type_policy');
        case 'subnet':
            return t('web.nb.node_type_subnet');
        case 'network':
            return t('web.nb.node_type_network');
        case 'gateway':
        default:
            return t('web.nb.node_type_gateway');
    }
};

const hoveredNode = computed<CanvasNode | null>(
    () => (hoveredNodeId.value ? graph.value.nodes.find(n => n.id === hoveredNodeId.value) ?? null : null),
);

// --- Peer-to-Peer Connections Chart / Matrix Data ---
const peerList = computed(() => {
    const map = new Map<string, { member_id: string; name: string; ip: string; online: boolean }>();
    for (const m of members.value) {
        map.set(m.member_id, {
            member_id: m.member_id,
            name: m.hostname_override || m.alias || m.hostname || m.device_id.slice(0, 8),
            ip: m.runtime_virtual_ipv4 || m.virtual_ipv4 || m.allocated_ipv4 || 'DHCP',
            online: m.online,
        });
    }
    for (const n of topology.value?.nodes ?? []) {
        if (!map.has(n.member_id)) {
            map.set(n.member_id, {
                member_id: n.member_id,
                name: n.hostname || n.device_id.slice(0, 8),
                ip: n.virtual_ipv4 || 'DHCP',
                online: n.online,
            });
        }
    }
    return [...map.values()];
});

const peerNameById = computed(() => new Map(peerList.value.map(p => [p.member_id, p.name])));

interface PeerLinkRow {
    key: string;
    sourceId: string;
    targetId: string;
    sourceName: string;
    targetName: string;
    mode: 'p2p' | 'relay' | 'route';
    protocol: string;
    latencyMs: number | null;
    rxBytes: number | null;
    txBytes: number | null;
}

const connectionLinks = computed<PeerLinkRow[]>(() => {
    const q = search.value.trim().toLowerCase();
    return (topology.value?.links ?? [])
        .map((link, idx) => {
            const sourceName = peerNameById.value.get(link.source_member_id) ?? link.source_member_id.slice(0, 8);
            const targetName = peerNameById.value.get(link.target_member_id) ?? link.target_member_id.slice(0, 8);
            const mode: 'p2p' | 'relay' | 'route' =
                link.kind === 'p2p' ? 'p2p' : link.kind === 'relay' ? 'relay' : 'route';
            const protocol = link.transport ? link.transport.toUpperCase() : mode === 'relay' ? 'RELAY' : 'ROUTE';
            return {
                key: `${link.source_member_id}->${link.target_member_id}:${link.kind}:${link.transport ?? ''}:${idx}`,
                sourceId: link.source_member_id,
                targetId: link.target_member_id,
                sourceName,
                targetName,
                mode,
                protocol,
                latencyMs: link.latency_ms,
                rxBytes: link.rx_bytes,
                txBytes: link.tx_bytes,
            };
        })
        .filter(row => {
            if (!q) return true;
            return `${row.sourceName} ${row.targetName} ${row.mode} ${row.protocol}`.toLowerCase().includes(q);
        });
});

const connectionStats = computed(() => {
    const rows = connectionLinks.value;
    const p2p = rows.filter(r => r.mode === 'p2p').length;
    const relay = rows.filter(r => r.mode === 'relay').length;
    const route = rows.filter(r => r.mode === 'route').length;
    const total = rows.length;
    const protoCounts = new Map<string, number>();
    for (const r of rows) {
        protoCounts.set(r.protocol, (protoCounts.get(r.protocol) ?? 0) + 1);
    }
    const protocols = [...protoCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([name, count]) => ({
            name,
            count,
            pct: total > 0 ? Math.round((count / total) * 100) : 0,
        }));
    return { p2p, relay, route, total, protocols };
});

const matrixLink = (sourceId: string, targetId: string): PeerLinkRow | undefined =>
    connectionLinks.value.find(r => r.sourceId === sourceId && r.targetId === targetId)
    ?? connectionLinks.value.find(r => r.sourceId === targetId && r.targetId === sourceId);

const formatBytes = (bytes: number | null) => {
    if (bytes == null) return '—';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const selectedPeerLinks = computed<PeerLinkRow[]>(() => {
    const mId = selectedNode.value?.memberId;
    if (!mId) return [];
    return connectionLinks.value.filter(r => r.sourceId === mId || r.targetId === mId);
});

// --- Pan & Zoom ---
const panX = ref(0);
const panY = ref(0);
const zoom = ref(1);
const dragging = ref(false);
let dragStartX = 0;
let dragStartY = 0;
let dragOriginX = 0;
let dragOriginY = 0;

const onCanvasPointerDown = (e: PointerEvent) => {
    if (perspective.value === 'connections') return;
    if ((e.target as HTMLElement | null)?.closest('.cc-node, .cc-overlay')) return;
    dragging.value = true;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    dragOriginX = panX.value;
    dragOriginY = panY.value;
};

const onCanvasPointerMove = (e: PointerEvent) => {
    if (!dragging.value) return;
    panX.value = dragOriginX + (e.clientX - dragStartX);
    panY.value = dragOriginY + (e.clientY - dragStartY);
};

const onCanvasPointerUp = () => {
    dragging.value = false;
};

const clampZoom = (val: number) => Math.min(1.75, Math.max(0.5, Number(val.toFixed(2))));
const zoomIn = () => { zoom.value = clampZoom(zoom.value + 0.15); };
const zoomOut = () => { zoom.value = clampZoom(zoom.value - 0.15); };
const zoomFit = () => { panX.value = 0; panY.value = 0; zoom.value = 1; };
const onCanvasWheel = (e: WheelEvent) => {
    if (perspective.value === 'connections') return;
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.08 : 0.08;
    zoom.value = clampZoom(zoom.value + delta);
};

// --- Selection & Inspector ---
const selectedNodeId = ref<string | null>(null);
const inspectorVisible = ref(false);
const editingGroupMembers = ref<string[]>([]);
const savingGroup = ref(false);
const groupConflict = ref(false);

const selectedNode = computed<CanvasNode | null>(
    () => graph.value.nodes.find(n => n.id === selectedNodeId.value) ?? null,
);

const neighborIds = computed<Set<string>>(() => {
    const set = new Set<string>();
    if (!selectedNodeId.value) return set;
    set.add(selectedNodeId.value);
    for (const edge of graph.value.edges) {
        if (edge.sourceId === selectedNodeId.value) set.add(edge.targetId);
        if (edge.targetId === selectedNodeId.value) set.add(edge.sourceId);
    }
    return set;
});

const isEdgeHighlighted = (edge: CanvasEdge) =>
    !selectedNodeId.value || edge.sourceId === selectedNodeId.value || edge.targetId === selectedNodeId.value;

const isNodeHighlighted = (node: CanvasNode) =>
    !selectedNodeId.value || neighborIds.value.has(node.id);

const selectNode = (node: CanvasNode) => {
    selectedNodeId.value = node.id;
    groupConflict.value = false;
    if (node.kind === 'group' && node.groupId && node.groupId !== '__all__') {
        const g = groups.value.find(item => item.id === node.groupId);
        editingGroupMembers.value = [...(g?.member_ids ?? [])];
    }
    inspectorVisible.value = true;
};

const clearSelection = () => {
    selectedNodeId.value = null;
    hoveredNodeId.value = null;
    inspectorVisible.value = false;
};

const memberOptions = computed(() =>
    members.value.map(m => ({
        label: m.hostname_override || m.alias || m.hostname || m.device_id,
        value: m.member_id,
    })),
);

const selectedMember = computed<CentralNetworkMember | undefined>(() =>
    selectedNode.value?.memberId ? members.value.find(m => m.member_id === selectedNode.value?.memberId) : undefined,
);

const selectedMemberGroups = computed(() =>
    selectedMember.value
        ? groups.value.filter(g => g.member_ids.includes(selectedMember.value!.member_id)).map(g => g.name)
        : [],
);

const selectedRule = computed<AclPolicyRule | undefined>(() =>
    selectedNode.value?.meta?.rule as AclPolicyRule | undefined,
);

const saveSelectedGroupMembers = async () => {
    if (!activeNetworkId.value || !selectedNode.value?.groupId || selectedNode.value.groupId === '__all__') return;
    savingGroup.value = true;
    groupConflict.value = false;
    try {
        const nextGroups = groups.value.map(g =>
            g.id === selectedNode.value?.groupId ? { ...g, member_ids: [...editingGroupMembers.value] } : g,
        );
        groups.value = await props.api.update_network_groups(activeNetworkId.value, nextGroups);
        toast.add({ severity: 'success', summary: t('web.nb.group_saved'), life: 2000 });
    } catch (e: any) {
        if (e?.response?.status === 409) {
            groupConflict.value = true;
        } else {
            toast.add({ severity: 'error', summary: e?.response?.data?.message ?? t('web.console.load_failed'), life: 4000 });
        }
    } finally {
        savingGroup.value = false;
    }
};

const quickActionLabel = computed(() => {
    if (perspective.value === 'peer' || perspective.value === 'connections') return t('web.nb.add_peer');
    if (perspective.value === 'networks') return t('web.nb.create_network');
    return t('web.nb.add_rule');
});

const runQuickAction = () => {
    if (perspective.value === 'peer' || perspective.value === 'connections') {
        void router.push({ name: 'deviceList' });
    } else if (perspective.value === 'networks') {
        void router.push({ name: 'networkList' });
    } else {
        void router.push({ name: 'accessControl' });
    }
};

const edgeStroke = (kind: CanvasEdge['kind']) => {
    switch (kind) {
        case 'allow':
            return '#22c55e';
        case 'deny':
            return '#ef4444';
        case 'p2p':
            return '#10b981';
        case 'relay':
            return '#f59e0b';
        case 'membership':
        case 'route':
        default:
            return '#525866';
    }
};
</script>

<template>
    <div
        class="console-page cc-root"
        :class="{ 'cc-root--scrollable': perspective === 'connections' }"
        @pointerdown="onCanvasPointerDown"
        @pointermove="onCanvasPointerMove"
        @pointerup="onCanvasPointerUp"
        @pointercancel="onCanvasPointerUp"
        @wheel="onCanvasWheel"
    >
        <!-- Top-left floating bar -->
        <div class="cc-overlay cc-top-left">
            <div class="cc-tabs" role="tablist" :aria-label="t('web.nb.control_center')">
                <button
                    type="button"
                    role="tab"
                    data-testid="cc-view-peer"
                    :aria-selected="perspective === 'peer'"
                    class="cc-tab"
                    :class="{ 'is-active': perspective === 'peer' }"
                    @click="perspective = 'peer'; clearSelection()"
                >
                    <i class="pi pi-desktop" aria-hidden="true"></i>
                    <span>{{ t('web.nb.perspective_peer') }}</span>
                </button>
                <button
                    type="button"
                    role="tab"
                    data-testid="cc-view-group"
                    :aria-selected="perspective === 'group'"
                    class="cc-tab"
                    :class="{ 'is-active': perspective === 'group' }"
                    @click="perspective = 'group'; clearSelection()"
                >
                    <i class="pi pi-folder" aria-hidden="true"></i>
                    <span>{{ t('web.nb.perspective_group') }}</span>
                </button>
                <button
                    type="button"
                    role="tab"
                    data-testid="cc-view-networks"
                    :aria-selected="perspective === 'networks'"
                    class="cc-tab"
                    :class="{ 'is-active': perspective === 'networks' }"
                    @click="perspective = 'networks'; clearSelection()"
                >
                    <i class="pi pi-globe" aria-hidden="true"></i>
                    <span>{{ t('web.nb.perspective_networks') }}</span>
                </button>
                <button
                    type="button"
                    role="tab"
                    data-testid="cc-view-connections"
                    :aria-selected="perspective === 'connections'"
                    class="cc-tab"
                    :class="{ 'is-active': perspective === 'connections' }"
                    @click="perspective = 'connections'; clearSelection()"
                >
                    <i class="pi pi-share-alt" aria-hidden="true"></i>
                    <span>{{ t('web.nb.perspective_connections') }}</span>
                </button>
            </div>

            <div class="cc-search-box">
                <i class="pi pi-search" aria-hidden="true"></i>
                <InputText
                    v-model="search"
                    data-testid="cc-search"
                    :placeholder="t('web.nb.search_graph')"
                    :aria-label="t('web.nb.search_graph')"
                    size="small"
                />
            </div>
        </div>

        <!-- Top-right floating bar -->
        <div class="cc-overlay cc-top-right">
            <span
                v-if="activeNetwork"
                class="nb-pill"
                data-testid="cc-active-network-badge"
            >
                <i class="pi pi-sitemap" aria-hidden="true"></i>
                <span>{{ activeNetwork.display_name }}</span>
            </span>
            <span
                class="nb-pill"
                :class="{
                    'nb-pill--emerald': liveState === 'live',
                    'nb-pill--amber': liveState === 'stale',
                    'nb-pill--muted': liveState === 'unavailable',
                }"
                data-testid="cc-live-pill"
            >
                <span class="cc-live-dot" :class="`cc-live-dot--${liveState}`"></span>
                <span>{{ livePillLabel }}</span>
            </span>
            <Button
                icon="pi pi-plus"
                :label="quickActionLabel"
                size="small"
                data-testid="cc-quick-action"
                @click="runQuickAction"
            />
        </div>

        <!-- Empty state: No networks at all -->
        <div v-if="networksLoaded && networks.length === 0" class="cc-empty-center cc-overlay">
            <div class="console-panel p-6 text-center max-w-md">
                <i class="pi pi-globe text-3xl muted mb-3 block" aria-hidden="true"></i>
                <h2 class="text-base font-semibold mb-2">{{ t('web.nb.no_networks') }}</h2>
                <p class="text-xs muted mb-4">{{ t('web.nb.no_network_graph_hint') }}</p>
                <Button icon="pi pi-plus" :label="t('web.nb.create_network')" @click="router.push({ name: 'networkList' })" />
            </div>
        </div>

        <!-- Connections Status Chart & Matrix View -->
        <div v-else-if="perspective === 'connections'" class="cc-connections-view" data-testid="cc-connections-panel">
            <div class="cc-conn-grid">
                <!-- Mode & Protocol Breakdown -->
                <section class="console-panel p-4 flex flex-col gap-4">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <h2 class="text-sm font-semibold m-0">{{ t('web.nb.conn_overview_title') }}</h2>
                        <span class="table-count">{{ t('web.nb.conn_total_links') }}: {{ connectionStats.total }}</span>
                    </div>

                    <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <div class="cc-stat-box">
                            <span class="text-xs muted">{{ t('web.nb.conn_direct_count') }}</span>
                            <strong class="text-xl" style="color: #10b981">{{ connectionStats.p2p }}</strong>
                        </div>
                        <div class="cc-stat-box">
                            <span class="text-xs muted">{{ t('web.nb.conn_relay_count') }}</span>
                            <strong class="text-xl" style="color: #f59e0b">{{ connectionStats.relay }}</strong>
                        </div>
                        <div class="cc-stat-box">
                            <span class="text-xs muted">{{ t('web.nb.conn_route_count') }}</span>
                            <strong class="text-xl">{{ connectionStats.route }}</strong>
                        </div>
                        <div class="cc-stat-box">
                            <span class="text-xs muted">{{ t('web.nb.peers') }}</span>
                            <strong class="text-xl">{{ peerList.length }}</strong>
                        </div>
                    </div>

                    <!-- Stacked bar chart for P2P vs Relay vs Route -->
                    <div v-if="connectionStats.total > 0" class="flex flex-col gap-2">
                        <div class="cc-stacked-bar" role="img" :aria-label="t('web.nb.conn_protocol_breakdown')">
                            <div
                                v-if="connectionStats.p2p > 0"
                                class="cc-bar-seg cc-bar-seg--p2p"
                                :style="{ width: `${(connectionStats.p2p / connectionStats.total) * 100}%` }"
                            ></div>
                            <div
                                v-if="connectionStats.relay > 0"
                                class="cc-bar-seg cc-bar-seg--relay"
                                :style="{ width: `${(connectionStats.relay / connectionStats.total) * 100}%` }"
                            ></div>
                            <div
                                v-if="connectionStats.route > 0"
                                class="cc-bar-seg cc-bar-seg--route"
                                :style="{ width: `${(connectionStats.route / connectionStats.total) * 100}%` }"
                            ></div>
                        </div>
                        <div class="flex flex-wrap items-center gap-2">
                            <span class="text-xs muted">{{ t('web.nb.conn_protocol_breakdown') }}:</span>
                            <span
                                v-for="proto in connectionStats.protocols"
                                :key="proto.name"
                                class="nb-pill mono-value"
                            >
                                {{ proto.name }} · {{ proto.count }} ({{ proto.pct }}%)
                            </span>
                        </div>
                    </div>
                </section>

                <!-- Peer-to-Peer Connectivity Matrix -->
                <section class="console-panel p-4 flex flex-col gap-3">
                    <h2 class="text-sm font-semibold m-0">{{ t('web.nb.conn_matrix_title') }}</h2>
                    <div v-if="peerList.length < 2" class="console-empty-state py-6">
                        <i class="pi pi-share-alt" aria-hidden="true"></i>
                        <h2>{{ t('web.nb.conn_empty') }}</h2>
                        <p>{{ t('web.nb.conn_empty_hint') }}</p>
                    </div>
                    <div v-else class="cc-matrix-wrap">
                        <table class="cc-matrix">
                            <thead>
                                <tr>
                                    <th>{{ t('web.nb.conn_source') }} \ {{ t('web.nb.conn_target') }}</th>
                                    <th v-for="colPeer in peerList" :key="`h-${colPeer.member_id}`">
                                        <span class="inline-flex items-center gap-1.5">
                                            <span class="status-dot" :class="colPeer.online ? 'online' : 'offline'"></span>
                                            <span>{{ colPeer.name }}</span>
                                        </span>
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr v-for="rowPeer in peerList" :key="`r-${rowPeer.member_id}`">
                                    <th>
                                        <span class="inline-flex items-center gap-1.5">
                                            <span class="status-dot" :class="rowPeer.online ? 'online' : 'offline'"></span>
                                            <span>{{ rowPeer.name }}</span>
                                        </span>
                                    </th>
                                    <td v-for="colPeer in peerList" :key="`c-${rowPeer.member_id}-${colPeer.member_id}`">
                                        <span v-if="rowPeer.member_id === colPeer.member_id" class="muted">—</span>
                                        <template v-else-if="matrixLink(rowPeer.member_id, colPeer.member_id)">
                                            <span
                                                class="nb-pill mono-value"
                                                :class="{
                                                    'nb-pill--emerald': matrixLink(rowPeer.member_id, colPeer.member_id)!.mode === 'p2p',
                                                    'nb-pill--amber': matrixLink(rowPeer.member_id, colPeer.member_id)!.mode === 'relay',
                                                    'nb-pill--muted': matrixLink(rowPeer.member_id, colPeer.member_id)!.mode === 'route',
                                                }"
                                            >
                                                {{ matrixLink(rowPeer.member_id, colPeer.member_id)!.mode.toUpperCase() }}
                                                <template v-if="matrixLink(rowPeer.member_id, colPeer.member_id)!.mode === 'p2p'">
                                                    · {{ matrixLink(rowPeer.member_id, colPeer.member_id)!.protocol }}
                                                </template>
                                                <template v-if="matrixLink(rowPeer.member_id, colPeer.member_id)!.latencyMs != null">
                                                    · {{ matrixLink(rowPeer.member_id, colPeer.member_id)!.latencyMs }}ms
                                                </template>
                                            </span>
                                        </template>
                                        <span v-else class="muted text-xs">—</span>
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </section>

                <!-- Active Peer Links Table -->
                <section class="console-panel">
                    <div class="section-heading">
                        <h2>{{ t('web.nb.conn_list_title') }}</h2>
                        <span class="table-count">{{ t('web.console.items', { count: connectionLinks.length }) }}</span>
                    </div>
                    <div v-if="connectionLinks.length === 0" class="console-empty-state py-6">
                        <p class="m-0">{{ t('web.nb.conn_empty_hint') }}</p>
                    </div>
                    <DataTable v-else :value="connectionLinks" dataKey="key" class="console-table" size="small" scrollable>
                        <Column field="sourceName" :header="t('web.nb.conn_source')" sortable />
                        <Column field="targetName" :header="t('web.nb.conn_target')" sortable />
                        <Column :header="t('web.nb.conn_mode')">
                            <template #body="{ data }">
                                <span
                                    class="nb-pill"
                                    :class="{
                                        'nb-pill--emerald': data.mode === 'p2p',
                                        'nb-pill--amber': data.mode === 'relay',
                                        'nb-pill--muted': data.mode === 'route',
                                    }"
                                >
                                    {{ data.mode === 'p2p' ? 'P2P' : data.mode === 'relay' ? 'Relay' : 'Route' }}
                                </span>
                            </template>
                        </Column>
                        <Column :header="t('web.nb.conn_protocol')">
                            <template #body="{ data }"><span class="mono-value">{{ data.protocol }}</span></template>
                        </Column>
                        <Column :header="t('web.nb.latency')">
                            <template #body="{ data }">
                                <span class="mono-value muted">{{ data.latencyMs == null ? '—' : `${data.latencyMs} ms` }}</span>
                            </template>
                        </Column>
                        <Column :header="t('web.nb.conn_traffic')">
                            <template #body="{ data }">
                                <span class="mono-value muted">↓ {{ formatBytes(data.rxBytes) }} · ↑ {{ formatBytes(data.txBytes) }}</span>
                            </template>
                        </Column>
                    </DataTable>
                </section>
            </div>
        </div>

        <!-- Empty state: Active network has 0 members & 0 groups -->
        <div v-else-if="isEmptyNetwork" class="cc-empty-center cc-overlay">
            <div class="console-panel p-6 text-center max-w-md">
                <i class="pi pi-objects-column text-3xl muted mb-3 block" aria-hidden="true"></i>
                <h2 class="text-base font-semibold mb-2">{{ t('web.nb.empty_graph_title') }}</h2>
                <p class="text-xs muted mb-4">{{ t('web.nb.empty_graph_hint') }}</p>
                <div class="flex flex-wrap justify-center gap-2">
                    <Button
                        icon="pi pi-plus"
                        :label="t('web.network_detail.add_member')"
                        size="small"
                        @click="router.push({ name: 'networkDetail', params: { networkId: activeNetworkId! } })"
                    />
                    <Button
                        icon="pi pi-key"
                        :label="t('web.nb.create_setup_key')"
                        size="small"
                        severity="secondary"
                        outlined
                        @click="router.push({ name: 'setupKeys' })"
                    />
                </div>
            </div>
        </div>

        <!-- Interactive SVG + HTML Graph Viewport -->
        <template v-else>
            <div
                class="cc-stage"
                :style="{
                    transform: `translate(${panX}px, ${panY}px) scale(${zoom})`,
                    width: `${graph.bounds.width}px`,
                    height: `${graph.bounds.height}px`,
                }"
            >
                <svg
                    class="cc-svg"
                    :width="graph.bounds.width"
                    :height="graph.bounds.height"
                    :viewBox="`0 0 ${graph.bounds.width} ${graph.bounds.height}`"
                >
                    <g v-for="edge in graph.edges" :key="edge.id">
                        <path
                            :d="edge.path"
                            fill="none"
                            :stroke="edgeStroke(edge.kind)"
                            :stroke-dasharray="edge.kind === 'allow' ? '5 4' : edge.kind === 'deny' ? '4 4' : undefined"
                            :stroke-width="isEdgeHighlighted(edge) ? 1.85 : 1.35"
                            :stroke-opacity="isEdgeHighlighted(edge) ? 0.92 : 0.22"
                            stroke-linecap="round"
                        />
                    </g>
                </svg>

                <!-- Edge midpoint pills -->
                <div
                    v-for="edge in graph.edges.filter(e => e.label)"
                    :key="`lbl-${edge.id}`"
                    class="cc-edge-label mono-value"
                    :style="{
                        left: `${edge.labelX}px`,
                        top: `${edge.labelY}px`,
                        opacity: isEdgeHighlighted(edge) ? 1 : 0.25,
                    }"
                >
                    {{ edge.label }}
                </div>

                <!-- HTML Node Cards -->
                <div
                    v-for="node in graph.nodes"
                    :key="node.id"
                    class="cc-node"
                    :class="[
                        `cc-node--${node.kind}`,
                        {
                            'is-selected': selectedNodeId === node.id,
                            'is-dimmed': !isNodeHighlighted(node),
                        },
                    ]"
                    :data-node-id="node.id"
                    :data-node-kind="node.kind"
                    :style="{
                        left: `${node.x}px`,
                        top: `${node.y}px`,
                        width: `${node.width}px`,
                        height: `${node.height}px`,
                    }"
                    role="button"
                    tabindex="0"
                    @click.stop="selectNode(node)"
                    @keydown.enter.prevent="selectNode(node)"
                    @mouseenter="hoveredNodeId = node.id"
                    @mouseleave="hoveredNodeId = hoveredNodeId === node.id ? null : hoveredNodeId"
                >
                    <!-- Policy Pill -->
                    <template v-if="node.kind === 'policy'">
                        <span
                            class="cc-policy-dot"
                            :class="node.action === 'deny' ? 'is-deny' : 'is-allow'"
                        ></span>
                        <span class="cc-node-title">{{ node.title }}</span>
                        <span v-if="node.badge" class="cc-policy-proto mono-value">{{ node.badge }}</span>
                    </template>

                    <!-- Group / Peer / Subnet / Gateway / Network Card -->
                    <template v-else>
                        <div class="cc-node-icon">
                            <i :class="nodeIconClass(node.kind)" aria-hidden="true"></i>
                        </div>
                        <div class="cc-node-body">
                            <div class="flex items-center gap-1.5 min-w-0">
                                <span
                                    v-if="node.online !== undefined"
                                    class="status-dot"
                                    :class="node.online ? 'online' : 'offline'"
                                ></span>
                                <span class="cc-node-title">{{ node.title }}</span>
                            </div>
                            <div v-if="node.subtitle" class="cc-node-sub mono-value">{{ node.subtitle }}</div>
                        </div>
                        <span v-if="node.badge" class="nb-pill shrink-0">{{ node.badge }}</span>
                        <button
                            v-if="node.expandable && node.groupId"
                            type="button"
                            class="cc-expand-btn"
                            :aria-label="node.expanded ? t('web.nb.collapse_group') : t('web.nb.expand_group')"
                            @click.stop="toggleGroupExpand(node.groupId)"
                        >
                            <i :class="node.expanded ? 'pi pi-chevron-down' : 'pi pi-chevron-right'" aria-hidden="true"></i>
                        </button>
                    </template>
                </div>
            </div>

            <!-- Bottom-center hover type bar (shows hovered card type or click hint) -->
            <div class="cc-overlay cc-bottom-center" data-testid="cc-hover-bar">
                <div v-if="hoveredNode" class="cc-hover-pill">
                    <i :class="nodeIconClass(hoveredNode.kind)" class="cc-hover-icon" aria-hidden="true"></i>
                    <span class="nb-pill nb-pill--emerald">{{ nodeTypeLabel(hoveredNode.kind) }}</span>
                    <span class="font-medium">{{ hoveredNode.title }}</span>
                    <span v-if="hoveredNode.subtitle" class="mono-value muted">{{ hoveredNode.subtitle }}</span>
                </div>
                <span v-else class="cc-hint-text muted text-xs">{{ t('web.nb.click_node_hint') }}</span>
            </div>

            <!-- Bottom-right collapsible legend + zoom controls -->
            <div class="cc-overlay cc-bottom-right-stack">
                <div v-if="legendOpen" class="cc-legend-card" data-testid="cc-legend">
                    <div class="cc-legend-header">
                        <span class="text-xs font-semibold">{{ t('web.nb.legend_title') }}</span>
                        <Button
                            icon="pi pi-times"
                            text
                            severity="secondary"
                            size="small"
                            class="cc-legend-close"
                            data-testid="cc-legend-toggle"
                            :aria-label="t('web.nb.legend_hide')"
                            @click="toggleLegend"
                        />
                    </div>
                    <div class="cc-legend-section">
                        <div class="cc-legend-sub">{{ t('web.nb.legend_nodes') }}</div>
                        <div class="cc-legend-grid">
                            <span class="cc-legend-item"><i class="pi pi-folder text-emerald-400"></i>{{ t('web.nb.node_type_group') }}</span>
                            <span class="cc-legend-item"><i class="pi pi-desktop text-emerald-400"></i>{{ t('web.nb.node_type_peer') }}</span>
                            <span class="cc-legend-item"><i class="pi pi-shield text-emerald-400"></i>{{ t('web.nb.node_type_policy') }}</span>
                            <span class="cc-legend-item"><i class="pi pi-directions text-emerald-400"></i>{{ t('web.nb.node_type_subnet') }}</span>
                            <span class="cc-legend-item"><i class="pi pi-server text-emerald-400"></i>{{ t('web.nb.node_type_gateway') }}</span>
                        </div>
                    </div>
                    <div class="cc-legend-section">
                        <div class="cc-legend-sub">{{ t('web.nb.legend_edges') }}</div>
                        <div class="cc-legend-grid">
                            <span class="cc-legend-item"><span class="cc-line-swatch cc-line-swatch--allow"></span>{{ t('web.nb.edge_allow') }}</span>
                            <span class="cc-legend-item"><span class="cc-line-swatch cc-line-swatch--deny"></span>{{ t('web.nb.edge_deny') }}</span>
                            <span class="cc-legend-item"><span class="cc-line-swatch cc-line-swatch--p2p"></span>{{ t('web.nb.edge_p2p') }}</span>
                            <span class="cc-legend-item"><span class="cc-line-swatch cc-line-swatch--relay"></span>{{ t('web.nb.edge_relay') }}</span>
                            <span class="cc-legend-item"><span class="cc-line-swatch cc-line-swatch--route"></span>{{ t('web.nb.edge_route') }}</span>
                        </div>
                    </div>
                </div>

                <div class="cc-bottom-right-controls">
                    <Button
                        v-if="!legendOpen"
                        icon="pi pi-info-circle"
                        :label="t('web.nb.legend_title')"
                        text
                        severity="secondary"
                        size="small"
                        data-testid="cc-legend-toggle"
                        :aria-label="t('web.nb.legend_show')"
                        @click="toggleLegend"
                    />
                    <span v-if="!legendOpen" class="topbar-divider"></span>
                    <Button icon="pi pi-minus" text severity="secondary" size="small" :aria-label="t('web.nb.zoom_out')" @click="zoomOut" />
                    <span class="mono-value text-xs px-1.5">{{ Math.round(zoom * 100) }}%</span>
                    <Button icon="pi pi-plus" text severity="secondary" size="small" :aria-label="t('web.nb.zoom_in')" @click="zoomIn" />
                    <Button :label="t('web.nb.zoom_fit')" text severity="secondary" size="small" @click="zoomFit" />
                </div>
            </div>
        </template>

        <!-- Contextual Inspector Drawer -->
        <Drawer
            v-model:visible="inspectorVisible"
            position="right"
            class="cc-inspector-drawer"
            :style="{ width: 'min(26rem, 94vw)' }"
            :header="selectedNode?.title || t('web.nb.inspector')"
            @hide="selectedNodeId = null"
        >
            <div v-if="selectedNode" class="flex flex-col gap-4">
                <!-- Peer Inspector -->
                <template v-if="selectedNode.kind === 'peer'">
                    <div class="flex items-center justify-between gap-2">
                        <span class="nb-pill" :class="selectedNode.online ? 'nb-pill--emerald' : 'nb-pill--muted'">
                            {{ selectedNode.online ? t('web.device.online') : t('web.nb.offline') }}
                        </span>
                        <span class="mono-value muted">{{ selectedNode.subtitle }}</span>
                    </div>
                    <div v-if="selectedMember?.error_msg" class="text-xs">
                        <Message severity="warn">{{ selectedMember.error_msg }}</Message>
                    </div>
                    <div class="flex flex-col gap-1.5">
                        <div class="text-xs font-semibold uppercase tracking-wide muted">{{ t('web.nb.groups') }}</div>
                        <div v-if="selectedMemberGroups.length" class="flex flex-wrap gap-1.5">
                            <span v-for="gName in selectedMemberGroups" :key="gName" class="nb-pill">{{ gName }}</span>
                        </div>
                        <div v-else class="text-xs muted">{{ t('web.nb.no_members_assigned') }}</div>
                    </div>
                    <div v-if="selectedMember?.proxy_cidrs?.length" class="flex flex-col gap-1.5">
                        <div class="text-xs font-semibold uppercase tracking-wide muted">{{ t('proxy_cidrs') }}</div>
                        <div class="flex flex-wrap gap-1.5">
                            <span v-for="cidr in selectedMember.proxy_cidrs" :key="cidr" class="nb-pill mono-value">{{ cidr }}</span>
                        </div>
                    </div>
                    <div class="flex flex-col gap-1.5">
                        <div class="text-xs font-semibold uppercase tracking-wide muted">{{ t('web.nb.peer_connections') }}</div>
                        <div v-if="selectedPeerLinks.length" class="flex flex-col gap-1.5">
                            <div
                                v-for="link in selectedPeerLinks"
                                :key="link.key"
                                class="flex items-center justify-between gap-2 p-2 rounded border border-surface text-xs"
                            >
                                <span class="truncate">{{ link.sourceId === selectedNode.memberId ? link.targetName : link.sourceName }}</span>
                                <span class="flex items-center gap-1.5 shrink-0">
                                    <span
                                        class="nb-pill mono-value"
                                        :class="{
                                            'nb-pill--emerald': link.mode === 'p2p',
                                            'nb-pill--amber': link.mode === 'relay',
                                            'nb-pill--muted': link.mode === 'route',
                                        }"
                                    >
                                        {{ link.mode.toUpperCase() }}<template v-if="link.mode === 'p2p'"> · {{ link.protocol }}</template>
                                    </span>
                                    <span class="mono-value muted">{{ link.latencyMs == null ? '—' : `${link.latencyMs}ms` }}</span>
                                </span>
                            </div>
                        </div>
                        <div v-else class="text-xs muted">{{ t('web.nb.no_peer_connections') }}</div>
                    </div>
                    <Button
                        v-if="activeNetworkId"
                        icon="pi pi-external-link"
                        :label="t('web.nb.view_node_detail')"
                        size="small"
                        outlined
                        @click="router.push({ name: 'networkDetail', params: { networkId: activeNetworkId } })"
                    />
                </template>

                <!-- Group Inspector -->
                <template v-else-if="selectedNode.kind === 'group'">
                    <div class="text-xs muted">{{ selectedNode.subtitle }}</div>
                    <template v-if="selectedNode.groupId && selectedNode.groupId !== '__all__'">
                        <Message v-if="groupConflict" severity="warn" :closable="false">
                            {{ t('web.nb.conflict_reload') }}
                            <Button :label="t('web.nb.reload')" text size="small" @click="loadData(false)" />
                        </Message>
                        <div class="flex flex-col gap-2">
                            <label class="text-xs font-semibold uppercase tracking-wide muted">
                                {{ t('web.nb.members_in_group') }}
                            </label>
                            <MultiSelect
                                v-model="editingGroupMembers"
                                :options="memberOptions"
                                optionLabel="label"
                                optionValue="value"
                                filter
                                :placeholder="t('web.nb.members_in_group')"
                                class="w-full"
                            />
                            <div class="flex gap-2">
                                <Button
                                    icon="pi pi-check"
                                    :label="t('web.common.save')"
                                    size="small"
                                    :loading="savingGroup"
                                    @click="saveSelectedGroupMembers"
                                />
                                <Button
                                    icon="pi pi-folder"
                                    :label="t('web.nb.open_in_groups')"
                                    size="small"
                                    severity="secondary"
                                    outlined
                                    @click="router.push({ name: 'groups' })"
                                />
                            </div>
                        </div>
                    </template>
                    <Button
                        v-else
                        icon="pi pi-shield"
                        :label="t('web.nb.open_in_acl')"
                        size="small"
                        outlined
                        @click="router.push({ name: 'accessControl' })"
                    />
                </template>

                <!-- Policy Rule Inspector -->
                <template v-else-if="selectedNode.kind === 'policy'">
                    <div class="flex items-center gap-2">
                        <span
                            class="nb-pill"
                            :class="selectedNode.action === 'deny' ? 'nb-pill--red' : 'nb-pill--emerald'"
                        >
                            {{ selectedNode.action === 'deny' ? t('web.acl.deny') : t('web.acl.allow') }}
                        </span>
                        <Tag v-if="selectedNode.badge" :value="selectedNode.badge" severity="secondary" />
                    </div>
                    <div v-if="selectedRule" class="flex flex-col gap-2 text-xs">
                        <div>
                            <span class="muted">{{ t('web.nb.rule_sources') }}: </span>
                            <span class="mono-value">{{ selectedRule.sources.length }}</span>
                        </div>
                        <div>
                            <span class="muted">{{ t('web.nb.rule_destinations') }}: </span>
                            <span class="mono-value">{{ selectedRule.destinations.length }}</span>
                        </div>
                    </div>
                    <Button
                        icon="pi pi-shield"
                        :label="t('web.nb.open_in_acl')"
                        size="small"
                        @click="router.push({ name: 'accessControl' })"
                    />
                </template>

                <!-- Subnet / Gateway Inspector -->
                <template v-else-if="selectedNode.kind === 'subnet' || selectedNode.kind === 'gateway'">
                    <div class="text-xs mono-value muted">{{ selectedNode.subtitle }}</div>
                    <Button
                        icon="pi pi-directions"
                        :label="t('web.nb.open_in_routing')"
                        size="small"
                        @click="router.push({ name: 'networkRouting' })"
                    />
                </template>

                <!-- Network Inspector -->
                <template v-else-if="selectedNode.kind === 'network'">
                    <div class="flex items-center justify-between gap-2">
                        <span class="mono-value text-xs muted">{{ selectedNode.subtitle }}</span>
                        <span v-if="selectedNode.badge" class="nb-pill">{{ selectedNode.badge }}</span>
                    </div>
                    <div class="flex flex-wrap gap-2">
                        <Button
                            v-if="selectedNode.networkId && selectedNode.networkId !== activeNetworkId"
                            icon="pi pi-check"
                            :label="t('web.nb.select_network')"
                            size="small"
                            @click="setActiveNetworkId(selectedNode.networkId!); perspective = 'group'"
                        />
                        <Button
                            v-if="selectedNode.networkId"
                            icon="pi pi-external-link"
                            :label="t('web.nb.open_in_networks')"
                            size="small"
                            severity="secondary"
                            outlined
                            @click="router.push({ name: 'networkDetail', params: { networkId: selectedNode.networkId } })"
                        />
                    </div>
                </template>
            </div>
        </Drawer>
    </div>
</template>

<style scoped>
.cc-root {
    position: relative;
    flex: 1;
    min-height: calc(100dvh - 52px);
    overflow: hidden;
    user-select: none;
    cursor: grab;
    background-color: var(--console-ground);
    background-image: radial-gradient(var(--console-canvas-dot) 1.25px, transparent 1.25px);
    background-size: 20px 20px;
}

.cc-root:active {
    cursor: grabbing;
}

.cc-root--scrollable {
    overflow-y: auto;
    user-select: text;
    cursor: default;
}

.cc-root--scrollable:active {
    cursor: default;
}

.cc-overlay {
    position: absolute;
    z-index: 10;
}

.cc-top-left {
    top: 16px;
    left: 16px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    max-width: calc(100% - 32px);
}

.cc-top-right {
    top: 16px;
    right: 16px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
}

.cc-bottom-center {
    bottom: 14px;
    left: 50%;
    transform: translateX(-50%);
    pointer-events: none;
    max-width: calc(100% - 320px);
}

.cc-hover-pill {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 6px 14px;
    border-radius: 999px;
    background: var(--console-panel);
    border: 1px solid var(--console-border);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
    font-size: 12px;
    white-space: nowrap;
}

.cc-hover-icon {
    color: var(--p-primary-color);
    font-size: 13px;
}

.cc-hint-text {
    display: inline-block;
    padding: 4px 10px;
}

.cc-bottom-right-stack {
    bottom: 14px;
    right: 16px;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 8px;
}

.cc-legend-card {
    width: 264px;
    padding: 10px 12px;
    border-radius: 10px;
    background: var(--console-panel);
    border: 1px solid var(--console-border);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.22);
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.cc-legend-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}

.cc-legend-close {
    width: 24px;
    height: 24px;
    padding: 0;
}

.cc-legend-section {
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding-top: 6px;
    border-top: 1px solid var(--console-border);
}

.cc-legend-sub {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--console-muted);
}

.cc-legend-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 5px 8px;
}

.cc-legend-item {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    color: var(--p-text-color);
    white-space: nowrap;
}

.cc-line-swatch {
    width: 18px;
    height: 0;
    display: inline-block;
    flex-shrink: 0;
}

.cc-line-swatch--allow { border-top: 2px dashed #22c55e; }
.cc-line-swatch--deny { border-top: 2px dashed #ef4444; }
.cc-line-swatch--p2p { border-top: 2px solid #10b981; }
.cc-line-swatch--relay { border-top: 2px solid #f59e0b; }
.cc-line-swatch--route { border-top: 2px solid #525866; }

.cc-bottom-right-controls {
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 3px 6px;
    border-radius: 8px;
    background: var(--console-panel);
    border: 1px solid var(--console-border);
}

.cc-tabs {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 3px;
    border-radius: 8px;
    background: var(--console-panel);
    border: 1px solid var(--console-border);
}

.cc-tab {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 11px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 550;
    color: var(--console-muted);
    transition: background-color 0.15s, color 0.15s;
}

.cc-tab:hover {
    color: var(--p-text-color);
}

.cc-tab.is-active {
    background: var(--p-highlight-background);
    color: var(--p-primary-color);
}

.cc-search-box {
    position: relative;
    display: flex;
    align-items: center;
}

.cc-search-box > .pi {
    position: absolute;
    left: 10px;
    font-size: 12px;
    color: var(--console-muted);
    pointer-events: none;
}

.cc-search-box :deep(.p-inputtext) {
    padding-left: 30px;
    width: 220px;
    background: var(--console-panel);
}

.cc-live-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    display: inline-block;
}

.cc-live-dot--live {
    background: #10b981;
    box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.22);
    animation: ccPulse 2s infinite;
}

.cc-live-dot--stale {
    background: #f59e0b;
}

.cc-live-dot--unavailable {
    background: var(--console-muted);
}

@keyframes ccPulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.45; }
}

.cc-empty-center {
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
    pointer-events: none;
}

.cc-empty-center > .console-panel {
    pointer-events: auto;
}

/* Connections Status Chart & Matrix */
.cc-connections-view {
    padding: 72px 24px 28px;
    max-width: 1400px;
    width: 100%;
    margin: 0 auto;
}

.cc-conn-grid {
    display: flex;
    flex-direction: column;
    gap: 18px;
}

.cc-stat-box {
    padding: 12px 14px;
    border-radius: 8px;
    background: var(--console-ground);
    border: 1px solid var(--console-border);
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.cc-stacked-bar {
    height: 10px;
    border-radius: 999px;
    overflow: hidden;
    display: flex;
    background: var(--console-ground);
    border: 1px solid var(--console-border);
}

.cc-bar-seg {
    height: 100%;
    transition: width 0.25s ease;
}

.cc-bar-seg--p2p { background: #10b981; }
.cc-bar-seg--relay { background: #f59e0b; }
.cc-bar-seg--route { background: #64748b; }

.cc-matrix-wrap {
    overflow-x: auto;
}

.cc-matrix {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
}

.cc-matrix th,
.cc-matrix td {
    padding: 9px 12px;
    border: 1px solid var(--console-border);
    text-align: left;
    white-space: nowrap;
}

.cc-matrix thead th {
    background: var(--console-ground);
    color: var(--console-muted);
    font-weight: 550;
}

.cc-matrix tbody th {
    background: var(--console-ground);
    font-weight: 550;
}

.cc-stage {
    position: relative;
    transform-origin: 0 0;
    margin-top: 60px;
}

.cc-svg {
    position: absolute;
    inset: 0;
    pointer-events: none;
}

.cc-edge-label {
    position: absolute;
    z-index: 2;
    transform: translate(-50%, -50%);
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 10.5px;
    background: var(--console-panel);
    border: 1px solid var(--console-border);
    color: var(--console-muted);
    pointer-events: none;
    white-space: nowrap;
}

.cc-node {
    position: absolute;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 12px;
    border-radius: 10px;
    background: var(--console-panel);
    border: 1px solid var(--console-border);
    cursor: pointer;
    transition: border-color 0.15s, box-shadow 0.15s, opacity 0.15s;
}

.cc-node:hover {
    border-color: var(--p-primary-color);
}

.cc-node.is-selected {
    border-color: var(--p-primary-color);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--p-primary-color) 28%, transparent);
}

.cc-node.is-dimmed {
    opacity: 0.25;
}

.cc-node--policy {
    border-radius: 999px;
    padding: 0 12px;
    gap: 8px;
    justify-content: space-between;
}

.cc-policy-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
}

.cc-policy-dot.is-allow {
    background: #22c55e;
}

.cc-policy-dot.is-deny {
    background: #ef4444;
}

.cc-policy-proto {
    font-size: 10.5px;
    padding: 1px 7px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--p-text-color) 6%, transparent);
    color: var(--console-muted);
    flex-shrink: 0;
    white-space: nowrap;
}

.cc-node-icon {
    width: 30px;
    height: 30px;
    border-radius: 7px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: color-mix(in srgb, var(--p-text-color) 5%, transparent);
    border: 1px solid var(--console-border);
    color: var(--p-primary-color);
    font-size: 13px;
    flex-shrink: 0;
}

.cc-node-body {
    min-width: 0;
    flex: 1;
}

.cc-node-title {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--p-text-color);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.cc-node-sub {
    font-size: 11px;
    color: var(--console-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.cc-expand-btn {
    width: 22px;
    height: 22px;
    border-radius: 5px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--console-muted);
    flex-shrink: 0;
}

.cc-expand-btn:hover {
    background: var(--p-content-hover-background);
    color: var(--p-text-color);
}

@media (max-width: 767px) {
    .cc-top-left {
        position: relative;
        top: 0;
        left: 0;
        padding: 12px 12px 0;
        max-width: none;
    }
    .cc-top-right {
        position: relative;
        top: 0;
        right: 0;
        padding: 8px 12px;
    }
    .cc-search-box :deep(.p-inputtext) {
        width: 100%;
    }
    .cc-stage {
        margin-top: 8px;
    }
    .cc-connections-view {
        padding: 12px;
    }
    .cc-bottom-center {
        display: none;
    }
    .cc-legend-card {
        display: none;
    }
}
</style>
