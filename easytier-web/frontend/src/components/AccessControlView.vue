<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { Button, Message } from 'primevue';
import ApiClient, { type AclPolicy, type CentralNetworkMember, type NetworkGroup } from '../modules/api';
import { useActiveNetwork } from '../modules/active-network';
import AclPolicyTab from './AclPolicyTab.vue';

const props = defineProps<{ api: ApiClient; centralEnabled?: boolean }>();
const router = useRouter();
const { t } = useI18n();

const { activeNetworkId, networks, networksLoaded, refreshNetworks } =
    useActiveNetwork(props.api, () => props.centralEnabled !== false);

const members = ref<CentralNetworkMember[] | undefined>(undefined);
const policy = ref<AclPolicy>({ default_action: 'allow', rules: [] });
const groups = ref<NetworkGroup[]>([]);
const errorMessage = ref('');
let requestId = 0;

const loadOverview = async () => {
    const id = ++requestId;
    errorMessage.value = '';
    try {
        await refreshNetworks();
        if (id !== requestId) return;
        const netId = activeNetworkId.value;
        if (!netId) {
            members.value = [];
            policy.value = { default_action: 'allow', rules: [] };
            groups.value = [];
            return;
        }
        const [membersRes, policyRes] = await Promise.all([
            props.api.list_network_members(netId),
            props.api.get_network_acl_policy(netId),
        ]);
        if (id !== requestId) return;
        members.value = membersRes.members ?? [];
        policy.value = policyRes.policy;
        groups.value = policyRes.groups ?? [];
    } catch (e: any) {
        if (id !== requestId) return;
        errorMessage.value = e?.response?.data?.message ?? t('web.console.load_failed');
    }
};

watch(activeNetworkId, () => {
    void loadOverview();
});

onMounted(() => {
    void loadOverview();
});

const enabledRulesCount = computed(() => policy.value.rules.filter(r => r.enabled).length);
</script>

<template>
    <div class="console-page">
        <header class="page-heading">
            <div>
                <h1>{{ t('web.nb.access_control_title') }}</h1>
                <p class="page-description">{{ t('web.nb.access_control_desc') }}</p>
            </div>
            <Button
                v-if="activeNetworkId"
                icon="pi pi-objects-column"
                :label="t('web.nb.view_control_center')"
                severity="secondary"
                outlined
                @click="router.push({ name: 'controlCenter' })"
            />
        </header>

        <Message v-if="errorMessage" severity="warn" :closable="false">{{ errorMessage }}</Message>

        <section v-if="networksLoaded && networks.length === 0" class="console-panel console-empty-state">
            <i class="pi pi-globe" aria-hidden="true"></i>
            <h2>{{ t('web.nb.no_networks') }}</h2>
            <p>{{ t('web.console.networks_empty_hint') }}</p>
            <Button icon="pi pi-plus" :label="t('web.nb.create_network_cta')" @click="router.push({ name: 'networkList' })" />
        </section>

        <template v-else-if="activeNetworkId">
            <section class="console-panel summary-strip">
                <div class="summary-stat">
                    <div class="summary-label">{{ t('web.nb.default_posture') }}</div>
                    <div class="summary-value text-xl">
                        {{ policy.default_action === 'deny' ? t('web.acl.default_deny') : t('web.acl.default_allow') }}
                    </div>
                </div>
                <div class="summary-stat">
                    <div class="summary-label">{{ t('web.nb.active_rules_count') }}</div>
                    <div class="summary-value text-xl">{{ enabledRulesCount }} / {{ policy.rules.length }}</div>
                </div>
                <div class="summary-stat">
                    <div class="summary-label">{{ t('web.nb.defined_groups_count') }}</div>
                    <div class="summary-value text-xl">{{ groups.length }}</div>
                </div>
                <div class="summary-stat">
                    <div class="summary-label">{{ t('web.nb.peers') }}</div>
                    <div class="summary-value text-xl">{{ members?.length ?? 0 }}</div>
                </div>
            </section>

            <AclPolicyTab :api="api" :network-id="activeNetworkId" :members="members" @saved="loadOverview" />
        </template>
    </div>
</template>
