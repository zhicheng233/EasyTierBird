import { computed, ref } from 'vue';
import ApiClient, { type CentralNetworkSummary } from './api';

const ACTIVE_NETWORK_KEY = 'console-active-network';

function readStoredNetworkId(): string | null {
    try {
        return localStorage.getItem(ACTIVE_NETWORK_KEY);
    } catch {
        return null;
    }
}

function writeStoredNetworkId(id: string | null) {
    try {
        if (id) {
            localStorage.setItem(ACTIVE_NETWORK_KEY, id);
        } else {
            localStorage.removeItem(ACTIVE_NETWORK_KEY);
        }
    } catch {
        // Ignore storage restrictions.
    }
}

const activeNetworkId = ref<string | null>(readStoredNetworkId());
const networks = ref<CentralNetworkSummary[]>([]);
const networksLoaded = ref(false);
const networksError = ref(false);
const loadingNetworks = ref(false);
let latestRefreshId = 0;

export function setActiveNetworkId(id: string | null) {
    activeNetworkId.value = id;
    writeStoredNetworkId(id);
}

export function useActiveNetwork(api: ApiClient, enabled?: () => boolean) {
    const activeNetwork = computed<CentralNetworkSummary | null>(
        () => networks.value.find(n => n.network_id === activeNetworkId.value) ?? null,
    );

    const refreshNetworks = async (): Promise<CentralNetworkSummary[]> => {
        if (enabled?.() === false) {
            return networks.value;
        }
        const reqId = ++latestRefreshId;
        loadingNetworks.value = true;
        try {
            const list = (await api.list_networks()) ?? [];
            if (reqId !== latestRefreshId) {
                return networks.value;
            }
            networks.value = list;
            networksLoaded.value = true;
            networksError.value = false;

            if (list.length === 0) {
                setActiveNetworkId(null);
            } else if (!activeNetworkId.value || !list.some(item => item.network_id === activeNetworkId.value)) {
                setActiveNetworkId(list[0].network_id);
            }
            return list;
        } catch (error) {
            if (reqId === latestRefreshId) {
                networksError.value = true;
                networksLoaded.value = true;
            }
            return networks.value;
        } finally {
            if (reqId === latestRefreshId) {
                loadingNetworks.value = false;
            }
        }
    };

    return {
        activeNetworkId,
        activeNetwork,
        networks,
        networksLoaded,
        networksError,
        loadingNetworks,
        refreshNetworks,
        setActiveNetworkId,
    };
}
