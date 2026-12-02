<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
    Button,
    Column,
    ConfirmDialog,
    DataTable,
    Dialog,
    InputNumber,
    Message,
    MultiSelect,
    Select,
    SelectButton,
    Skeleton,
    Tag,
    useConfirm,
    useToast,
} from 'primevue';
import ApiClient, { type EnrollmentKey, type NetworkGroup } from '../modules/api';
import { useActiveNetwork } from '../modules/active-network';

const props = defineProps<{ api: ApiClient; centralEnabled?: boolean }>();
const toast = useToast();
const confirm = useConfirm();
const { t } = useI18n();

const { networks, refreshNetworks } = useActiveNetwork(props.api, () => props.centralEnabled !== false);

const keys = ref<EnrollmentKey[]>([]);
const loading = ref(false);
const dialogError = ref('');
const errorMessage = ref('');
const oneTimeCommand = ref('');

// Create Setup Key dialog state
const createVisible = ref(false);
const creating = ref(false);
const scopeNetworkId = ref<string | null>(null);
const keyType = ref<'one_off' | 'reusable'>('one_off');
const maxUses = ref(5);
const expiresInSeconds = ref(86400);
const defaultGroups = ref<string[]>([]);
const availableGroups = ref<NetworkGroup[]>([]);

const keyTypeOptions = computed(() => [
    { label: t('web.nb.one_off'), value: 'one_off' },
    { label: t('web.nb.reusable'), value: 'reusable' },
]);

const ttlOptions = computed(() => [
    { label: t('web.nb.ttl_1h'), value: 3600 },
    { label: t('web.nb.ttl_24h'), value: 86400 },
    { label: t('web.nb.ttl_7d'), value: 7 * 86400 },
    { label: t('web.nb.ttl_30d'), value: 30 * 86400 },
]);

const groupOptions = computed(() => availableGroups.value.map(g => ({ label: g.name, value: g.name })));

const networkName = (networkId?: string | null) => {
    if (!networkId) return t('web.nb.all_networks');
    return networks.value.find(n => n.network_id === networkId)?.display_name ?? networkId.slice(0, 8);
};

const keyStatus = (key: EnrollmentKey) => {
    const nowSec = Date.now() / 1000;
    if (key.expires_at <= nowSec) return { label: t('web.nb.key_expired'), severity: 'danger' as const };
    if (key.remaining_uses <= 0) return { label: t('web.nb.key_exhausted'), severity: 'warn' as const };
    return { label: t('web.nb.key_active'), severity: 'success' as const };
};

const loadData = async () => {
    loading.value = true;
    errorMessage.value = '';
    try {
        const [keysRes] = await Promise.all([props.api.list_enrollment_keys(), refreshNetworks()]);
        keys.value = keysRes ?? [];
    } catch (e: any) {
        errorMessage.value = e?.response?.data?.message ?? t('web.console.load_failed');
    } finally {
        loading.value = false;
    }
};

watch(scopeNetworkId, async (netId) => {
    defaultGroups.value = [];
    availableGroups.value = [];
    if (!netId) return;
    try {
        availableGroups.value = (await props.api.list_network_groups(netId)) ?? [];
    } catch {
        availableGroups.value = [];
    }
});

const openCreate = () => {
    dialogError.value = '';
    scopeNetworkId.value = null;
    keyType.value = 'one_off';
    maxUses.value = 5;
    expiresInSeconds.value = 86400;
    defaultGroups.value = [];
    createVisible.value = true;
};

const createKey = async () => {
    if (creating.value) return;
    creating.value = true;
    errorMessage.value = '';
    dialogError.value = '';
    try {
        const created = await props.api.create_enrollment_key({
            network_id: scopeNetworkId.value || undefined,
            expires_in_seconds: expiresInSeconds.value,
            max_uses: keyType.value === 'one_off' ? 1 : Math.max(1, maxUses.value),
            default_groups: defaultGroups.value,
        });
        oneTimeCommand.value = created.command;
        createVisible.value = false;
        await loadData();
    } catch (e: any) {
        dialogError.value = e?.response?.data?.message ?? t('web.console.load_failed');
    } finally {
        creating.value = false;
    }
};

const copyCommand = async () => {
    try {
        await navigator.clipboard.writeText(oneTimeCommand.value);
        toast.add({ severity: 'success', summary: t('web.common.confirm'), life: 1500 });
    } catch (e) {
        console.error(e);
    }
};

const revokeKey = (key: EnrollmentKey) => {
    confirm.require({
        header: t('web.nb.revoke'),
        message: t('web.nb.revoke_key_confirm', { id: key.id.slice(0, 8) }),
        acceptLabel: t('web.common.confirm'),
        rejectLabel: t('web.common.cancel'),
        accept: async () => {
            try {
                await props.api.revoke_enrollment_key(key.id);
                await loadData();
            } catch (e: any) {
                errorMessage.value = e?.response?.data?.message ?? t('web.console.load_failed');
            }
        },
    });
};

onMounted(() => {
    void loadData();
});

onUnmounted(() => {
    oneTimeCommand.value = '';
});
</script>

<template>
    <div class="console-page">
        <ConfirmDialog />
        <header class="page-heading">
            <div>
                <h1>{{ t('web.nb.setup_keys_title') }}</h1>
                <p class="page-description">{{ t('web.nb.setup_keys_desc') }}</p>
            </div>
            <Button icon="pi pi-plus" :label="t('web.nb.create_setup_key')" @click="openCreate" />
        </header>

        <Message v-if="errorMessage" severity="warn" :closable="false">{{ errorMessage }}</Message>

        <Message v-if="oneTimeCommand" severity="success" :closable="false">
            <div class="flex flex-col gap-2">
                <div class="font-semibold text-sm">{{ t('web.nb.one_time_command_title') }}</div>
                <p class="text-xs m-0">{{ t('web.nb.one_time_command_hint') }}</p>
                <div class="flex flex-wrap items-center gap-2">
                    <code class="mono-value flex-1 p-2 rounded" style="background: var(--console-ground); word-break: break-all">{{ oneTimeCommand }}</code>
                    <Button :label="t('web.nb.copy_command')" icon="pi pi-copy" size="small" outlined @click="copyCommand" />
                    <Button :label="t('web.nb.dismiss')" text size="small" @click="oneTimeCommand = ''" />
                </div>
            </div>
        </Message>

        <section class="console-panel">
            <div class="list-toolbar">
                <span class="table-count">{{ t('web.console.items', { count: keys.length }) }}</span>
                <Button icon="pi pi-refresh" text severity="secondary" :aria-label="t('web.console.refresh')" :loading="loading" @click="loadData()" />
            </div>

            <div v-if="loading && keys.length === 0" class="loading-rows">
                <Skeleton v-for="i in 3" :key="i" height="2.2rem" />
            </div>
            <div v-else-if="keys.length === 0" class="console-empty-state">
                <i class="pi pi-key" aria-hidden="true"></i>
                <h2>{{ t('web.nb.setup_keys_empty') }}</h2>
                <p>{{ t('web.nb.setup_keys_empty_hint') }}</p>
                <Button icon="pi pi-plus" :label="t('web.nb.create_setup_key')" @click="openCreate" />
            </div>
            <template v-else>
                <DataTable :value="keys" dataKey="id" class="console-table desktop-list" size="small" scrollable>
                    <Column :header="t('web.nb.key_id')">
                        <template #body="{ data }"><span class="mono-value">{{ data.id.length > 14 ? `${data.id.slice(0, 8)}…${data.id.slice(-4)}` : data.id }}</span></template>
                    </Column>
                    <Column :header="t('web.nb.scope')">
                        <template #body="{ data }"><span class="nb-pill">{{ networkName(data.network_id) }}</span></template>
                    </Column>
                    <Column field="remaining_uses" :header="t('web.nb.remaining_uses')" />
                    <Column :header="t('web.nb.expires_at')">
                        <template #body="{ data }"><span class="muted">{{ new Date(data.expires_at * 1000).toLocaleString() }}</span></template>
                    </Column>
                    <Column :header="t('web.nb.status')">
                        <template #body="{ data }"><Tag :value="keyStatus(data).label" :severity="keyStatus(data).severity" /></template>
                    </Column>
                    <Column :header="t('web.console.manage')" style="width: 7rem">
                        <template #body="{ data }">
                            <Button :label="t('web.nb.revoke')" text severity="danger" size="small" @click="revokeKey(data)" />
                        </template>
                    </Column>
                </DataTable>

                <div class="mobile-list">
                    <article v-for="item in keys" :key="item.id" class="mobile-list-item">
                        <div class="flex items-center justify-between gap-2">
                            <span class="mono-value font-medium">{{ item.id.length > 14 ? `${item.id.slice(0, 8)}…${item.id.slice(-4)}` : item.id }}</span>
                            <Tag :value="keyStatus(item).label" :severity="keyStatus(item).severity" />
                        </div>
                        <div class="flex flex-wrap items-center justify-between gap-2 mt-2 text-xs muted">
                            <span>{{ networkName(item.network_id) }} · {{ item.remaining_uses }}</span>
                            <Button :label="t('web.nb.revoke')" text severity="danger" size="small" @click="revokeKey(item)" />
                        </div>
                    </article>
                </div>
            </template>
        </section>

        <!-- Create Setup Key Dialog -->
        <Dialog v-model:visible="createVisible" modal class="console-dialog" :header="t('web.nb.create_setup_key')" :style="{ width: '32rem' }">
            <div class="flex flex-col gap-3">
                <Message v-if="dialogError" severity="error" :closable="false">{{ dialogError }}</Message>
                <div class="flex flex-col gap-1">
                    <label class="text-xs font-medium muted">{{ t('web.nb.scope') }}</label>
                    <Select v-model="scopeNetworkId" :options="networks" optionLabel="display_name"
                        optionValue="network_id" :placeholder="t('web.nb.all_networks')" showClear />
                </div>
                <div class="flex flex-col gap-1">
                    <label class="text-xs font-medium muted">{{ t('web.nb.key_type') }}</label>
                    <SelectButton v-model="keyType" :options="keyTypeOptions" optionLabel="label" optionValue="value" :allow-empty="false" size="small" />
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div class="flex flex-col gap-1">
                        <label class="text-xs font-medium muted">{{ t('web.nb.expires_in') }}</label>
                        <Select v-model="expiresInSeconds" :options="ttlOptions" optionLabel="label" optionValue="value" />
                    </div>
                    <div v-if="keyType === 'reusable'" class="flex flex-col gap-1">
                        <label class="text-xs font-medium muted">{{ t('web.nb.max_uses') }}</label>
                        <InputNumber v-model="maxUses" :min="1" :max="10000" fluid />
                    </div>
                </div>
                <div v-if="scopeNetworkId" class="flex flex-col gap-1">
                    <label class="text-xs font-medium muted">{{ t('web.nb.auto_groups') }}</label>
                    <MultiSelect v-model="defaultGroups" :options="groupOptions" optionLabel="label"
                        optionValue="value" :placeholder="t('web.nb.auto_groups')" />
                </div>
            </div>
            <template #footer>
                <Button :label="t('web.common.cancel')" text severity="secondary" @click="createVisible = false" />
                <Button :label="t('web.nb.create_setup_key')" icon="pi pi-key" :loading="creating" @click="createKey" />
            </template>
        </Dialog>
    </div>
</template>
