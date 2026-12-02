<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { v4 as uuidv4 } from 'uuid';
import {
    Button,
    Column,
    ConfirmDialog,
    DataTable,
    Dialog,
    Drawer,
    InputText,
    Message,
    MultiSelect,
    Skeleton,
    useConfirm,
    useToast,
} from 'primevue';
import ApiClient, { type AclPolicy, type CentralNetworkMember, type NetworkGroup } from '../modules/api';
import { useActiveNetwork } from '../modules/active-network';

const props = defineProps<{ api: ApiClient; centralEnabled?: boolean }>();
const router = useRouter();
const toast = useToast();
const confirm = useConfirm();
const { t } = useI18n();

const { activeNetworkId, networks, networksLoaded, refreshNetworks } =
    useActiveNetwork(props.api, () => props.centralEnabled !== false);

const groups = ref<NetworkGroup[]>([]);
const members = ref<CentralNetworkMember[]>([]);
const policy = ref<AclPolicy>({ default_action: 'allow', rules: [] });
const search = ref('');
const loading = ref(false);
const saving = ref(false);
const conflict = ref(false);
const errorMessage = ref('');

let requestId = 0;

const loadData = async () => {
    const id = ++requestId;
    loading.value = true;
    errorMessage.value = '';
    conflict.value = false;
    try {
        await refreshNetworks();
        if (id !== requestId) return;
        const netId = activeNetworkId.value;
        if (!netId) {
            groups.value = [];
            members.value = [];
            policy.value = { default_action: 'allow', rules: [] };
            return;
        }
        const [groupsRes, membersRes, policyRes] = await Promise.all([
            props.api.list_network_groups(netId),
            props.api.list_network_members(netId),
            props.api.get_network_acl_policy(netId),
        ]);
        if (id !== requestId) return;
        groups.value = groupsRes ?? [];
        members.value = membersRes.members ?? [];
        policy.value = policyRes.policy;
    } catch (e: any) {
        if (id !== requestId) return;
        conflict.value = e?.response?.status === 409;
        errorMessage.value = conflict.value
            ? t('web.nb.conflict_reload')
            : (e?.response?.data?.message ?? t('web.console.load_failed'));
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

const memberNameById = computed(() => {
    const map = new Map<string, string>();
    for (const m of members.value) {
        map.set(m.member_id, m.hostname_override || m.alias || m.hostname || m.device_id.slice(0, 8));
    }
    return map;
});

const policyUsageCount = (groupName: string) =>
    policy.value.rules.filter(rule =>
        rule.sources.some(s => s.type === 'group' && s.name === groupName)
        || rule.destinations.some(d => d.type === 'group' && d.name === groupName),
    ).length;

const filteredGroups = computed(() => {
    const q = search.value.trim().toLowerCase();
    if (!q) return groups.value;
    return groups.value.filter(g => g.name.toLowerCase().includes(q));
});

const persistGroups = async (next: NetworkGroup[]) => {
    if (!activeNetworkId.value) return false;
    saving.value = true;
    errorMessage.value = '';
    conflict.value = false;
    try {
        groups.value = await props.api.update_network_groups(activeNetworkId.value, next);
        toast.add({ severity: 'success', summary: t('web.nb.group_saved'), life: 2000 });
        return true;
    } catch (e: any) {
        if (e?.response?.status === 409) {
            conflict.value = true;
            errorMessage.value = t('web.nb.conflict_reload');
        } else {
            errorMessage.value = e?.response?.data?.message ?? t('web.console.load_failed');
        }
        return false;
    } finally {
        saving.value = false;
    }
};

// Create Group Modal
const createVisible = ref(false);
const newGroupName = ref('');
const newGroupMemberIds = ref<string[]>([]);
const dialogError = ref('');

const memberOptions = computed(() =>
    members.value.map(m => ({
        label: m.hostname_override || m.alias || m.hostname || m.device_id,
        value: m.member_id,
    })),
);

const openCreateGroup = () => {
    newGroupName.value = '';
    newGroupMemberIds.value = [];
    dialogError.value = '';
    createVisible.value = true;
};

const createGroup = async () => {
    const name = newGroupName.value.trim();
    if (!name) return;
    if (groups.value.some(g => g.name.toLowerCase() === name.toLowerCase())) {
        toast.add({ severity: 'warn', summary: t('web.nb.group_exists'), life: 3000 });
        return;
    }
    const ok = await persistGroups([
        ...groups.value,
        { id: uuidv4(), name, member_ids: [...newGroupMemberIds.value] },
    ]);
    if (!ok) dialogError.value = errorMessage.value;
    if (ok) createVisible.value = false;
};

// Edit Group Members Drawer
const editVisible = ref(false);
const editingGroup = ref<NetworkGroup | null>(null);
const editingMemberIds = ref<string[]>([]);

const openEditMembers = (group: NetworkGroup) => {
    dialogError.value = '';
    editingGroup.value = group;
    editingMemberIds.value = [...group.member_ids];
    editVisible.value = true;
};

const saveEditMembers = async () => {
    if (!editingGroup.value) return;
    const next = groups.value.map(g =>
        g.id === editingGroup.value?.id ? { ...g, member_ids: [...editingMemberIds.value] } : g,
    );
    const ok = await persistGroups(next);
    if (!ok) dialogError.value = errorMessage.value;
    if (ok) editVisible.value = false;
};

// Delete Group
const deleteGroup = (group: NetworkGroup) => {
    confirm.require({
        header: t('web.common.delete'),
        message: t('web.nb.delete_group_confirm', { name: group.name }),
        acceptLabel: t('web.common.confirm'),
        rejectLabel: t('web.common.cancel'),
        accept: async () => {
            await persistGroups(groups.value.filter(g => g.id !== group.id));
        },
    });
};
</script>

<template>
    <div class="console-page">
        <ConfirmDialog />
        <header class="page-heading">
            <div>
                <h1>{{ t('web.nb.groups_title') }}</h1>
                <p class="page-description">{{ t('web.nb.groups_desc') }}</p>
            </div>
            <Button v-if="activeNetworkId" icon="pi pi-plus" :label="t('web.nb.add_group')" @click="openCreateGroup" />
        </header>

        <Message v-if="errorMessage" severity="warn" :closable="false">
            <span>{{ errorMessage }}</span>
            <Button v-if="conflict" :label="t('web.nb.reload')" text size="small" @click="loadData()" />
        </Message>

        <section v-if="networksLoaded && networks.length === 0" class="console-panel console-empty-state">
            <i class="pi pi-globe" aria-hidden="true"></i>
            <h2>{{ t('web.nb.no_networks') }}</h2>
            <p>{{ t('web.console.networks_empty_hint') }}</p>
            <Button icon="pi pi-plus" :label="t('web.nb.create_network_cta')" @click="router.push({ name: 'networkList' })" />
        </section>

        <section v-else class="console-panel">
            <div class="list-toolbar">
                <span class="search-field">
                    <i class="pi pi-search" aria-hidden="true"></i>
                    <InputText v-model="search" :placeholder="t('web.nb.group_name')" :aria-label="t('web.nb.group_name')" />
                </span>
                <div class="flex items-center gap-3">
                    <span class="table-count">{{ t('web.console.items', { count: filteredGroups.length }) }}</span>
                    <Button icon="pi pi-refresh" text severity="secondary" :aria-label="t('web.console.refresh')" :loading="loading" @click="loadData()" />
                </div>
            </div>

            <div v-if="loading && groups.length === 0" class="loading-rows">
                <Skeleton v-for="i in 3" :key="i" height="2.2rem" />
            </div>
            <div v-else-if="filteredGroups.length === 0" class="console-empty-state">
                <i class="pi pi-folder" aria-hidden="true"></i>
                <h2>{{ search ? t('web.console.no_results') : t('web.nb.groups_empty') }}</h2>
                <p v-if="!search">{{ t('web.nb.groups_empty_hint') }}</p>
                <Button v-if="!search" icon="pi pi-plus" :label="t('web.nb.add_group')" @click="openCreateGroup" />
            </div>
            <template v-else>
                <DataTable :value="filteredGroups" dataKey="id" class="console-table desktop-list" size="small" scrollable>
                    <Column field="name" :header="t('web.nb.group_name')" sortable>
                        <template #body="{ data }">
                            <div class="flex items-center gap-2 font-medium">
                                <span class="entity-icon"><i class="pi pi-folder" aria-hidden="true"></i></span>
                                <span>{{ data.name }}</span>
                            </div>
                        </template>
                    </Column>
                    <Column :header="t('web.nb.peers')">
                        <template #body="{ data }">
                            <div class="flex flex-wrap items-center gap-1.5">
                                <span class="nb-pill">{{ t('web.nb.peers_count', { count: data.member_ids.length }) }}</span>
                                <span
                                    v-for="mId in data.member_ids.slice(0, 4)"
                                    :key="mId"
                                    class="nb-pill nb-pill--muted"
                                >
                                    {{ memberNameById.get(mId) || mId.slice(0, 8) }}
                                </span>
                                <span v-if="data.member_ids.length > 4" class="text-xs muted">+{{ data.member_ids.length - 4 }}</span>
                            </div>
                        </template>
                    </Column>
                    <Column :header="t('web.nb.used_in_policies')" style="width: 11rem">
                        <template #body="{ data }">
                            <span class="nb-pill">{{ t('web.nb.rules_suffix', { count: policyUsageCount(data.name) }) }}</span>
                        </template>
                    </Column>
                    <Column :header="t('web.console.manage')" style="width: 10rem">
                        <template #body="{ data }">
                            <div class="flex items-center gap-1">
                                <Button icon="pi pi-users" text rounded severity="secondary"
                                    :aria-label="t('web.nb.edit_members')" @click="openEditMembers(data)" />
                                <Button icon="pi pi-trash" text rounded severity="danger"
                                    :aria-label="t('web.common.delete')" @click="deleteGroup(data)" />
                            </div>
                        </template>
                    </Column>
                </DataTable>

                <div class="mobile-list">
                    <article v-for="group in filteredGroups" :key="group.id" class="mobile-list-item">
                        <div class="flex items-center justify-between gap-2">
                            <div class="flex items-center gap-2 font-medium min-w-0">
                                <i class="pi pi-folder muted" aria-hidden="true"></i>
                                <span class="truncate">{{ group.name }}</span>
                            </div>
                            <span class="nb-pill">{{ t('web.nb.peers_count', { count: group.member_ids.length }) }}</span>
                        </div>
                        <div class="flex items-center justify-between gap-2 mt-2">
                            <span class="text-xs muted">{{ t('web.nb.rules_suffix', { count: policyUsageCount(group.name) }) }}</span>
                            <div class="flex items-center gap-1">
                                <Button :label="t('web.nb.edit_members')" text size="small" @click="openEditMembers(group)" />
                                <Button :label="t('web.common.delete')" text severity="danger" size="small" @click="deleteGroup(group)" />
                            </div>
                        </div>
                    </article>
                </div>
            </template>
        </section>

        <!-- Create Group Dialog -->
        <Dialog v-model:visible="createVisible" modal class="console-dialog" :header="t('web.nb.add_group')" :style="{ width: '28rem' }">
            <div class="flex flex-col gap-3">
                <Message v-if="dialogError" severity="error" :closable="false">{{ dialogError }}</Message>
                <div class="flex flex-col gap-1">
                    <label for="nb-new-group-name" class="text-xs font-medium muted">{{ t('web.nb.group_name') }}</label>
                    <InputText id="nb-new-group-name" v-model="newGroupName" :placeholder="t('web.nb.group_name_placeholder')" @keydown.enter="createGroup" />
                </div>
                <div class="flex flex-col gap-1">
                    <label class="text-xs font-medium muted">{{ t('web.nb.members_in_group') }}</label>
                    <MultiSelect v-model="newGroupMemberIds" :options="memberOptions" optionLabel="label"
                        optionValue="value" filter :placeholder="t('web.nb.members_in_group')" />
                </div>
            </div>
            <template #footer>
                <Button :label="t('web.common.cancel')" text severity="secondary" @click="createVisible = false" />
                <Button :label="t('web.common.confirm')" icon="pi pi-check" :loading="saving" :disabled="!newGroupName.trim()" @click="createGroup" />
            </template>
        </Dialog>

        <!-- Edit Members Drawer -->
        <Drawer v-model:visible="editVisible" position="right" :header="`${t('web.nb.edit_members')} · ${editingGroup?.name ?? ''}`"
            :style="{ width: 'min(28rem, 96vw)' }">
            <div class="flex flex-col gap-4">
                <Message v-if="dialogError" severity="error" :closable="false">{{ dialogError }}</Message>
                <div class="flex flex-col gap-1.5">
                    <label class="text-xs font-medium muted">{{ t('web.nb.members_in_group') }}</label>
                    <MultiSelect v-model="editingMemberIds" :options="memberOptions" optionLabel="label"
                        optionValue="value" filter :placeholder="t('web.nb.members_in_group')" class="w-full" />
                </div>
                <div class="flex justify-end gap-2">
                    <Button :label="t('web.common.cancel')" text severity="secondary" @click="editVisible = false" />
                    <Button :label="t('web.common.save')" icon="pi pi-check" :loading="saving" @click="saveEditMembers" />
                </div>
            </div>
        </Drawer>
    </div>
</template>
