<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { v4 as uuidv4 } from 'uuid';
import {
    Button,
    Checkbox,
    ConfirmDialog,
    InputSwitch,
    InputText,
    Message,
    Select,
    useConfirm,
    useToast,
} from 'primevue';
import { useDialog } from 'primevue/usedialog';
import ApiClient, { type CentralNetworkDetail, type ConsoleInfo, type TransportProfile } from '../modules/api';
import { useActiveNetwork } from '../modules/active-network';
import { normalizeVirtualSubnet } from '../modules/virtual-subnet';
import ChangePassword from './ChangePassword.vue';

const props = defineProps<{ api: ApiClient; centralEnabled?: boolean }>();
const router = useRouter();
const toast = useToast();
const confirm = useConfirm();
const dialog = useDialog();
const { t } = useI18n();

const { activeNetworkId, networks, networksLoaded, refreshNetworks } =
    useActiveNetwork(props.api, () => props.centralEnabled !== false);

const consoleInfo = ref<ConsoleInfo | null>(null);
const network = ref<CentralNetworkDetail | null>(null);
const loading = ref(false);
const saving = ref(false);
const errorMessage = ref('');

const form = ref({
    display_name: '',
    virtual_cidr: '',
    secure_mode: false,
    transport_profile: 'balanced' as TransportProfile,
    network_secret: '',
    regenerate_secret: false,
});

let requestId = 0;

const profileOptions = computed(() => [
    { label: t('web.nb.profile_balanced'), value: 'balanced' },
    { label: t('web.nb.profile_tcp_first'), value: 'tcp_first' },
    { label: t('web.nb.profile_websocket_only'), value: 'websocket_only' },
    { label: t('web.nb.profile_relay_only'), value: 'relay_only' },
]);

const loadData = async () => {
    const id = ++requestId;
    loading.value = true;
    errorMessage.value = '';
    try {
        const [infoRes] = await Promise.all([
            props.api.get_console_info().catch(() => null),
            refreshNetworks(),
        ]);
        if (id !== requestId) return;
        if (infoRes) consoleInfo.value = infoRes;

        const netId = activeNetworkId.value;
        if (!netId) {
            network.value = null;
            return;
        }
        const detail = await props.api.get_network(netId);
        if (id !== requestId) return;
        network.value = detail;
        form.value = {
            display_name: detail.display_name,
            virtual_cidr: detail.virtual_cidr ?? '',
            secure_mode: detail.secure_mode ?? false,
            transport_profile: detail.transport_profile ?? 'balanced',
            network_secret: '',
            regenerate_secret: false,
        };
    } catch (e: any) {
        if (id !== requestId) return;
        errorMessage.value = e?.response?.data?.message ?? t('web.console.load_failed');
    } finally {
        if (id === requestId) loading.value = false;
    }
};

watch(activeNetworkId, () => {
    void loadData();
});

onMounted(() => {
    void loadData();
});

const saveNetworkSettings = async () => {
    if (!activeNetworkId.value || !network.value) return;
    saving.value = true;
    errorMessage.value = '';
    try {
        const secret = form.value.regenerate_secret ? uuidv4() : form.value.network_secret.trim() || undefined;
        const updated = await props.api.update_network(
            activeNetworkId.value,
            {
                display_name: form.value.display_name.trim() || network.value.display_name,
                network_name: null,
                networking_method: network.value.networking_method,
                public_server_url: network.value.public_server_url ?? null,
                peer_urls: network.value.peer_urls ?? [],
                virtual_cidr: normalizeVirtualSubnet(form.value.virtual_cidr) || null,
                secure_mode: form.value.secure_mode,
                transport_profile: form.value.transport_profile,
            },
            secret,
        );
        network.value = updated;
        form.value.network_secret = '';
        form.value.regenerate_secret = false;
        await refreshNetworks();
        toast.add({ severity: 'success', summary: t('web.device_management.config_saved'), life: 2000 });
    } catch (e: any) {
        errorMessage.value = e?.response?.data?.message ?? t('web.console.load_failed');
    } finally {
        saving.value = false;
    }
};

const confirmDeleteNetwork = () => {
    if (!activeNetworkId.value || !network.value) return;
    const targetId = activeNetworkId.value;
    const targetName = network.value.display_name;
    confirm.require({
        header: t('web.network_detail.delete'),
        message: t('web.network_detail.delete_confirm', { name: targetName }),
        acceptLabel: t('web.common.confirm'),
        rejectLabel: t('web.common.cancel'),
        accept: async () => {
            try {
                await props.api.delete_network(targetId);
                await refreshNetworks();
                await loadData();
                toast.add({ severity: 'success', summary: t('web.network_detail.delete'), life: 2000 });
            } catch (e: any) {
                errorMessage.value = e?.response?.data?.message ?? String(e);
            }
        },
    });
};

const openChangePassword = () => {
    dialog.open(ChangePassword, {
        props: { modal: true, header: t('web.main.change_password') },
        data: { api: props.api },
    });
};
</script>

<template>
    <div class="console-page">
        <ConfirmDialog />
        <header class="page-heading">
            <div>
                <h1>{{ t('web.nb.settings_title') }}</h1>
                <p class="page-description">{{ t('web.nb.settings_desc') }}</p>
            </div>
        </header>

        <Message v-if="errorMessage" severity="error" :closable="false">{{ errorMessage }}</Message>

        <div class="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
            <!-- Active Network Settings -->
            <section class="console-panel p-5">
                <div class="flex items-center justify-between gap-2 pb-3 mb-4 border-b border-surface">
                    <h2 class="text-sm font-semibold">{{ t('web.nb.network_settings_card') }}</h2>
                    <span v-if="network" class="nb-pill">{{ network.display_name }}</span>
                </div>

                <div v-if="networksLoaded && networks.length === 0" class="console-empty-state">
                    <i class="pi pi-globe" aria-hidden="true"></i>
                    <h2>{{ t('web.nb.no_networks') }}</h2>
                    <Button icon="pi pi-plus" :label="t('web.nb.create_network_cta')" @click="router.push({ name: 'networkList' })" />
                </div>

                <div v-else-if="network" class="flex flex-col gap-4">
                    <div class="flex flex-col gap-1">
                        <label for="nb-settings-name" class="text-xs font-medium muted">{{ t('web.network_list.display_name') }}</label>
                        <InputText id="nb-settings-name" v-model="form.display_name" />
                    </div>
                    <div class="flex flex-col gap-1">
                        <label for="nb-settings-cidr" class="text-xs font-medium muted">{{ t('web.network_list.virtual_cidr') }}</label>
                        <InputText id="nb-settings-cidr" v-model="form.virtual_cidr"
                            :placeholder="t('web.network_list.virtual_cidr_placeholder')"
                            @blur="form.virtual_cidr = normalizeVirtualSubnet(form.virtual_cidr)" />
                    </div>
                    <div class="flex flex-col gap-1">
                        <label for="nb-settings-profile" class="text-xs font-medium muted">{{ t('web.nb.transport_profile') }}</label>
                        <Select id="nb-settings-profile" v-model="form.transport_profile" :options="profileOptions"
                            optionLabel="label" optionValue="value" />
                    </div>
                    <div class="flex items-center justify-between gap-2 py-1">
                        <label for="nb-settings-secure" class="text-sm font-medium">{{ t('web.network_list.secure_mode') }}</label>
                        <InputSwitch inputId="nb-settings-secure" v-model="form.secure_mode" />
                    </div>
                    <div class="flex flex-col gap-2">
                        <label for="nb-settings-secret" class="text-xs font-medium muted">{{ t('network_secret') }}</label>
                        <InputText id="nb-settings-secret" v-model="form.network_secret"
                            :placeholder="t('web.network_list.network_secret_placeholder')" />
                        <div class="flex items-center gap-2">
                            <Checkbox inputId="nb-regen-secret" v-model="form.regenerate_secret" :binary="true" />
                            <label for="nb-regen-secret" class="text-xs muted">{{ t('web.network_detail.regenerate_secret') }}</label>
                        </div>
                    </div>
                    <div class="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-surface">
                        <Button :label="t('web.network_detail.delete')" severity="danger" text size="small"
                            icon="pi pi-trash" @click="confirmDeleteNetwork" />
                        <Button :label="t('web.common.save')" icon="pi pi-check" :loading="saving" @click="saveNetworkSettings" />
                    </div>
                </div>
            </section>

            <!-- Account & Controller Info -->
            <section class="console-panel p-5 flex flex-col gap-4">
                <div class="pb-3 border-b border-surface">
                    <h2 class="text-sm font-semibold">{{ t('web.nb.account_settings_card') }}</h2>
                </div>

                <div v-if="consoleInfo" class="flex flex-col gap-3 text-sm">
                    <div class="flex items-center justify-between gap-2">
                        <span class="muted">{{ t('web.nb.username') }}</span>
                        <span class="mono-value">{{ consoleInfo.username }}</span>
                    </div>
                    <div v-if="consoleInfo.display_username" class="flex items-center justify-between gap-2">
                        <span class="muted">{{ t('web.nb.display_name') }}</span>
                        <span>{{ consoleInfo.display_username }}</span>
                    </div>
                    <div class="flex items-center justify-between gap-2">
                        <span class="muted">{{ t('web.nb.protocol') }}</span>
                        <span class="nb-pill mono-value">{{ consoleInfo.config_server_protocol.toUpperCase() }} :{{ consoleInfo.config_server_port }}</span>
                    </div>
                </div>

                <div class="pt-3 border-t border-surface flex justify-end">
                    <Button icon="pi pi-key" :label="t('web.nb.change_password')" severity="secondary" outlined
                        @click="openChangePassword" />
                </div>
            </section>
        </div>
    </div>
</template>
