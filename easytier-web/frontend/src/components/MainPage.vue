<script setup lang="ts">
import { applyThemeMode, nextThemeMode, storedThemeMode, themeModeIcon, type ThemeMode } from '../modules/theme';
import { I18nUtils } from 'easytier-frontend-lib';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { Button, Drawer, Menu, OverlayBadge, Popover, Select, TieredMenu, useToast } from 'primevue';
import { useRoute, useRouter } from 'vue-router';
import { useDialog } from 'primevue/usedialog';
import ChangePassword from './ChangePassword.vue';
import Icon from '../assets/easytier.png';
import { useI18n } from 'vue-i18n';
import ApiClient, { type BlockedDevice, type ManagedDevice } from '../modules/api';
import { getApiBase } from '../modules/api-host';
import { enrollCommand as buildEnrollCommand } from '../modules/enroll';
import { useActiveNetwork } from '../modules/active-network';

const { t } = useI18n();
const router = useRouter();
const toast = useToast();
const route = useRoute();
const api = new ApiClient(getApiBase(), () => router.push({ name: 'login' }));
const dialog = useDialog();

const themeMode = ref<ThemeMode>(storedThemeMode());
const themeIcon = computed(() => themeModeIcon(themeMode.value));
const cycleThemeMode = () => {
    const next = nextThemeMode(themeMode.value);
    themeMode.value = next;
    applyThemeMode(next);
};

const SIDEBAR_COLLAPSED_KEY = 'console-sidebar-collapsed';
const sidebarCollapsed = ref(localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === 'true');
const toggleSidebarCollapse = () => {
    sidebarCollapsed.value = !sidebarCollapsed.value;
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(sidebarCollapsed.value));
};

const userMenu = ref();
const userMenuItems = computed(() => [
    {
        label: t('web.main.change_password'),
        icon: 'pi pi-key',
        command: () => dialog.open(ChangePassword, {
            props: { modal: true, header: t('web.main.change_password') },
            data: { api },
        }),
    },
    {
        label: t('web.main.logout'),
        icon: 'pi pi-sign-out',
        command: async () => {
            try {
                await api.logout();
            } catch (e) {
                console.error('logout failed', e);
            }
            router.push({ name: 'login' });
        },
    },
]);

const enrollBell = ref();
const enrollInfo = ref<import('../modules/api').ConsoleInfo | null>(null);
const enrollLoading = ref(false);
const centralEnabled = computed(() => enrollInfo.value?.webhook_auth === false);

const {
    activeNetworkId,
    networks,
    refreshNetworks,
    setActiveNetworkId,
} = useActiveNetwork(api, () => centralEnabled.value);

const blockedDevices = ref<BlockedDevice[]>([]);
const managedDevices = ref<ManagedDevice[]>([]);

const loadBlockedDevices = async () => {
    if (!centralEnabled.value) return;
    try {
        blockedDevices.value = (await api.list_blocked_devices()) ?? [];
    } catch {
        // Notifications are best-effort.
    }
};

const loadPendingDevices = async () => {
    if (!centralEnabled.value) return;
    try {
        managedDevices.value = (await api.list_managed_devices()) ?? [];
    } catch {
        // Pending count badge is best-effort.
    }
};

let networkTimer: number | undefined;
const loadNavigation = async () => {
    if (!enrollInfo.value) {
        try {
            enrollInfo.value = await api.get_console_info();
        } catch (error) {
            console.error('Failed to load console mode', error);
            return;
        }
    }
    if (!centralEnabled.value) return;
    await Promise.all([refreshNetworks(), loadBlockedDevices(), loadPendingDevices()]);
};

onMounted(() => {
    loadNavigation();
    networkTimer = window.setInterval(loadNavigation, 10_000);
});
onUnmounted(() => window.clearInterval(networkTimer));

const CENTRAL_ONLY_ROUTES = new Set([
    'controlCenter',
    'groups',
    'setupKeys',
    'accessControl',
    'networkRouting',
    'consoleSettings',
    'auditEvents',
    'networkList',
    'networkDetail',
    'management',
]);

watch([() => enrollInfo.value?.webhook_auth, () => route.name], ([external, name]) => {
    if (external && typeof name === 'string' && CENTRAL_ONLY_ROUTES.has(name)) {
        router.replace({ name: 'dashboard' });
    }
});

const enrollCommand = computed(() =>
    enrollInfo.value && (enrollInfo.value.webhook_auth || enrollInfo.value.legacy_username_tokens)
        ? buildEnrollCommand(enrollInfo.value)
        : '',
);

const toggleEnrollBell = async (event: Event) => {
    enrollBell.value.toggle(event);
    if (!enrollInfo.value && !enrollLoading.value) {
        enrollLoading.value = true;
        try {
            enrollInfo.value = await api.get_console_info();
        } catch (e) {
            console.error(e);
        } finally {
            enrollLoading.value = false;
        }
    }
};

const copyEnrollCommand = async () => {
    try {
        await navigator.clipboard.writeText(enrollCommand.value);
        toast.add({ severity: 'success', summary: t('web.common.confirm'), life: 1500 });
    } catch (e) {
        console.error(e);
    }
};

const blockedAttemptCount = computed(() =>
    blockedDevices.value.filter(device => device.attempt_count > 0).length,
);
const pendingDeviceCount = computed(() =>
    managedDevices.value.filter(device => device.status === 'pending').length,
);
const blockBell = ref();
const toggleBlockBell = (event: Event) => blockBell.value.toggle(event);
const unblockDevice = async (device: BlockedDevice) => {
    try {
        await api.unblock_device(device.id);
        await loadBlockedDevices();
    } catch (e: any) {
        toast.add({ severity: 'error', summary: t('web.console.blocked_devices'), detail: e?.response?.data?.message ?? String(e), life: 5000 });
    }
};

type NavItem = {
    key: string;
    label: string;
    icon: string;
    to: { name: string; params?: Record<string, string> };
    badge?: string;
    child?: boolean;
};

const workspaceNavigation = computed<NavItem[]>(() => {
    if (!centralEnabled.value) {
        return [
            { key: 'dashboard', label: t('web.main.dashboard'), icon: 'pi pi-chart-pie', to: { name: 'dashboard' } },
            { key: 'deviceList', label: t('web.nb.peers'), icon: 'pi pi-desktop', to: { name: 'deviceList' } },
        ];
    }
    return [
        { key: 'controlCenter', label: t('web.nb.control_center'), icon: 'pi pi-objects-column', to: { name: 'controlCenter' } },
        { key: 'dashboard', label: t('web.main.dashboard'), icon: 'pi pi-chart-pie', to: { name: 'dashboard' } },
        {
            key: 'deviceList',
            label: t('web.nb.peers'),
            icon: 'pi pi-desktop',
            to: { name: 'deviceList' },
            badge: pendingDeviceCount.value > 0 ? String(pendingDeviceCount.value) : undefined,
        },
        { key: 'groups', label: t('web.nb.groups'), icon: 'pi pi-folder', to: { name: 'groups' } },
        { key: 'setupKeys', label: t('web.nb.setup_keys'), icon: 'pi pi-key', to: { name: 'setupKeys' } },
    ];
});

const networkNavigation = computed<NavItem[]>(() => [
    { key: 'accessControl', label: t('web.nb.access_control'), icon: 'pi pi-shield', to: { name: 'accessControl' } },
    { key: 'networkRouting', label: t('web.nb.network_routing'), icon: 'pi pi-directions', to: { name: 'networkRouting' } },
    { key: 'networkList', label: t('web.nb.networks'), icon: 'pi pi-globe', to: { name: 'networkList' } },
    ...networks.value.map(network => ({
        key: `network:${network.network_id}`,
        label: network.display_name || network.network_name,
        icon: 'pi pi-sitemap',
        to: { name: 'networkDetail', params: { networkId: network.network_id } },
        badge: `${network.online_member_count}/${network.member_count}`,
        child: true,
    })),
]);

const accountNavigation = computed<NavItem[]>(() => [
    { key: 'consoleSettings', label: t('web.nb.settings'), icon: 'pi pi-cog', to: { name: 'consoleSettings' } },
    { key: 'auditEvents', label: t('web.nb.audit_events'), icon: 'pi pi-history', to: { name: 'auditEvents' } },
]);

const activeKey = computed(() => {
    if (route.name === 'networkDetail') return `network:${route.params.networkId}`;
    if (route.name === 'deviceManagement') return 'deviceList';
    if (typeof route.name === 'string') return route.name;
    return '';
});

const pageTitle = computed(() => {
    if (route.name === 'networkDetail') {
        const network = networks.value.find(item => `network:${item.network_id}` === activeKey.value);
        if (network) return network.display_name || network.network_name;
        return t('web.nb.networks');
    }
    return [...workspaceNavigation.value, ...networkNavigation.value, ...accountNavigation.value]
        .find(item => item.key === activeKey.value)?.label ?? t('web.main.dashboard');
});

const NETWORK_SCOPED_ROUTES = new Set([
    'controlCenter',
    'groups',
    'accessControl',
    'networkRouting',
    'consoleSettings',
]);
const showTopbarNetworkSelector = computed(() =>
    centralEnabled.value
    && typeof route.name === 'string'
    && NETWORK_SCOPED_ROUTES.has(route.name)
    && networks.value.length > 0,
);

const userInitial = computed(() => {
    const name = (enrollInfo.value?.display_username || enrollInfo.value?.username || 'U').trim();
    return (name[0] || 'U').toUpperCase();
});
const userDisplayName = computed(() => enrollInfo.value?.display_username || enrollInfo.value?.username || t('web.console.account'));
const controllerModeLabel = computed(() => (enrollInfo.value?.config_server_protocol || 'udp').toUpperCase());

const forceShowSideBar = ref(false);
const mainContent = ref<HTMLElement>();

// 切换页面后关闭移动端侧边栏。
watch(() => route.fullPath, () => { forceShowSideBar.value = false; });
</script>

<template>
    <div class="web-console" :class="{ 'sidebar-collapsed': sidebarCollapsed }">
        <a class="skip-link" href="#main-content" @click.prevent="mainContent?.focus()">{{ t('web.console.skip_content') }}</a>
        <aside class="console-sidebar">
            <div class="console-sidebar-header">
                <RouterLink :to="{ name: 'dashboard' }" class="console-brand">
                    <img :src="Icon" alt="" />
                    <span class="console-brand-text">EasyTier<span class="brand-caption">{{ t('web.console.console') }}</span></span>
                </RouterLink>
                <Button :icon="sidebarCollapsed ? 'pi pi-angle-double-right' : 'pi pi-angle-double-left'"
                    text severity="secondary" size="small" class="sidebar-collapse-btn"
                    :aria-label="t('web.nb.collapse_sidebar')" v-tooltip.right="t('web.nb.collapse_sidebar')"
                    @click="toggleSidebarCollapse" />
            </div>
            <nav :aria-label="t('web.console.navigation')" class="console-sidebar-nav">
                <Menu :model="workspaceNavigation" :aria-label="t('web.console.navigation')" class="console-navigation">
                    <template #item="{ item, props }">
                        <RouterLink :to="item.to" custom v-slot="{ href, navigate }">
                            <a v-bind="props.action" :href="href" @click="navigate"
                                :title="sidebarCollapsed && typeof item.label === 'string' ? item.label : undefined"
                                :class="{ 'is-active': activeKey === item.key }" :aria-current="activeKey === item.key ? 'page' : undefined">
                                <span v-bind="props.icon" aria-hidden="true"></span>
                                <span v-bind="props.label">{{ item.label }}</span>
                                <span v-if="item.badge" class="nav-badge">{{ item.badge }}</span>
                            </a>
                        </RouterLink>
                    </template>
                </Menu>

                <template v-if="centralEnabled">
                    <div class="nb-section-label">{{ t('web.nb.section_networking') }}</div>
                    <Menu :model="networkNavigation" :aria-label="t('web.main.network_list')" class="console-navigation">
                        <template #item="{ item, props }">
                            <RouterLink :to="item.to" custom v-slot="{ href, navigate }">
                                <a v-bind="props.action" :href="href" @click="navigate"
                                    :title="sidebarCollapsed && typeof item.label === 'string' ? item.label : undefined"
                                    :class="{ 'is-active': activeKey === item.key, 'nav-child': item.child }" :aria-current="activeKey === item.key ? 'page' : undefined">
                                    <span v-bind="props.icon" aria-hidden="true"></span>
                                    <span v-bind="props.label">{{ item.label }}</span>
                                    <span v-if="item.badge" class="nav-badge">{{ item.badge }}</span>
                                </a>
                            </RouterLink>
                        </template>
                    </Menu>

                    <div class="console-nav-account">
                        <div class="nb-section-label" style="padding-top: 4px">{{ t('web.nb.section_account') }}</div>
                        <Menu :model="accountNavigation" :aria-label="t('web.nb.section_account')" class="console-navigation">
                            <template #item="{ item, props }">
                                <RouterLink :to="item.to" custom v-slot="{ href, navigate }">
                                    <a v-bind="props.action" :href="href" @click="navigate"
                                        :title="sidebarCollapsed && typeof item.label === 'string' ? item.label : undefined"
                                        :class="{ 'is-active': activeKey === item.key }" :aria-current="activeKey === item.key ? 'page' : undefined">
                                        <span v-bind="props.icon" aria-hidden="true"></span>
                                        <span v-bind="props.label">{{ item.label }}</span>
                                    </a>
                                </RouterLink>
                            </template>
                        </Menu>
                    </div>
                </template>
            </nav>
            <div class="console-footer-meta">
                <span class="mono-value">{{ controllerModeLabel }} · v2.7.1</span>
                <a href="https://easytier.cn" target="_blank" rel="noopener noreferrer" class="console-footer-docs"
                    :aria-label="t('web.console.documentation')">
                    <i class="pi pi-book" aria-hidden="true"></i>
                    <i class="pi pi-arrow-up-right" aria-hidden="true" style="font-size: 10px"></i>
                </a>
            </div>
        </aside>

        <Drawer v-model:visible="forceShowSideBar" :header="t('web.console.navigation')" class="console-mobile-nav">
            <nav :aria-label="t('web.console.navigation')" class="flex flex-col gap-2">
                <Menu :model="workspaceNavigation" :aria-label="t('web.console.navigation')" class="console-navigation">
                    <template #item="{ item, props }">
                        <RouterLink :to="item.to" custom v-slot="{ href, navigate }">
                            <a v-bind="props.action" :href="href" @click="navigate($event); forceShowSideBar = false"
                                :class="{ 'is-active': activeKey === item.key }" :aria-current="activeKey === item.key ? 'page' : undefined">
                                <span v-bind="props.icon" aria-hidden="true"></span>
                                <span v-bind="props.label">{{ item.label }}</span>
                                <span v-if="item.badge" class="nav-badge">{{ item.badge }}</span>
                            </a>
                        </RouterLink>
                    </template>
                </Menu>
                <template v-if="centralEnabled">
                    <div class="nb-section-label">{{ t('web.nb.section_networking') }}</div>
                    <Menu :model="networkNavigation" :aria-label="t('web.main.network_list')" class="console-navigation">
                        <template #item="{ item, props }">
                            <RouterLink :to="item.to" custom v-slot="{ href, navigate }">
                                <a v-bind="props.action" :href="href" @click="navigate($event); forceShowSideBar = false"
                                    :class="{ 'is-active': activeKey === item.key, 'nav-child': item.child }" :aria-current="activeKey === item.key ? 'page' : undefined">
                                    <span v-bind="props.icon" aria-hidden="true"></span>
                                    <span v-bind="props.label">{{ item.label }}</span>
                                    <span v-if="item.badge" class="nav-badge">{{ item.badge }}</span>
                                </a>
                            </RouterLink>
                        </template>
                    </Menu>
                    <div class="nb-section-label">{{ t('web.nb.section_account') }}</div>
                    <Menu :model="accountNavigation" :aria-label="t('web.nb.section_account')" class="console-navigation">
                        <template #item="{ item, props }">
                            <RouterLink :to="item.to" custom v-slot="{ href, navigate }">
                                <a v-bind="props.action" :href="href" @click="navigate($event); forceShowSideBar = false"
                                    :class="{ 'is-active': activeKey === item.key }" :aria-current="activeKey === item.key ? 'page' : undefined">
                                    <span v-bind="props.icon" aria-hidden="true"></span>
                                    <span v-bind="props.label">{{ item.label }}</span>
                                </a>
                            </RouterLink>
                        </template>
                    </Menu>
                </template>
            </nav>
        </Drawer>

        <div class="console-workspace">
            <header class="console-topbar">
                <div class="flex flex-wrap items-center gap-2 min-w-0">
                    <Button icon="pi pi-bars" text severity="secondary" class="mobile-nav-toggle"
                        :aria-label="t('web.console.navigation')" @click="forceShowSideBar = true" />
                    <span class="topbar-brand">{{ t('web.console.workspace') }}</span>
                    <i class="pi pi-angle-right topbar-brand" aria-hidden="true"></i>
                    <span class="font-medium truncate">{{ pageTitle }}</span>
                    <Select v-if="showTopbarNetworkSelector"
                        :modelValue="activeNetworkId"
                        :options="networks"
                        optionLabel="display_name"
                        optionValue="network_id"
                        :placeholder="t('web.nb.select_network')"
                        :aria-label="t('web.nb.active_network')"
                        size="small"
                        class="ml-1 max-w-[10rem] sm:max-w-[14rem]"
                        @update:model-value="setActiveNetworkId($event)" />
                </div>
                <div class="flex items-center gap-1.5">
                    <Button icon="pi pi-objects-column" :label="t('web.console.enroll_title')"
                        severity="secondary" outlined size="small" class="enroll-button"
                        :aria-label="t('web.console.enroll_title')"
                        @click="toggleEnrollBell" />
                    <Popover ref="enrollBell" appendTo="body" style="min-width: 34rem">
                        <div class="flex flex-col gap-2">
                            <span class="font-semibold">{{ t('web.console.enroll_title') }}</span>
                            <p class="text-sm muted m-0">{{ t('web.console.enroll_hint') }}</p>
                            <div v-if="enrollLoading" class="text-sm muted">{{ t('web.common.loading') }}</div>
                            <template v-else-if="enrollInfo">
                                <RouterLink v-if="!enrollCommand" :to="{ name: 'setupKeys' }" @click="enrollBell.hide()">
                                    {{ t('web.console.enroll_title') }} →
                                </RouterLink>
                                <div v-else class="flex items-center gap-2">
                                    <code class="mono-value flex-1 p-2 rounded"
                                        style="background: var(--console-ground); word-break: break-all">{{ enrollCommand }}</code>
                                    <Button icon="pi pi-copy" severity="secondary" outlined size="small"
                                        :aria-label="t('web.console.enroll_copy')" @click="copyEnrollCommand" />
                                </div>
                                <p v-if="enrollCommand" class="text-xs muted m-0">
                                    {{ enrollInfo.webhook_auth ? t('web.console.enroll_webhook_note') : t('web.console.enroll_token_note') }}
                                </p>
                            </template>
                        </div>
                    </Popover>
                    <OverlayBadge v-if="centralEnabled && blockedAttemptCount > 0" :value="String(blockedAttemptCount)" severity="danger">
                        <Button icon="pi pi-bell" text severity="secondary" size="small"
                            :aria-label="t('web.console.blocked_devices')" @click="toggleBlockBell" />
                    </OverlayBadge>
                    <Button v-else-if="centralEnabled" icon="pi pi-bell" text severity="secondary" size="small"
                        :aria-label="t('web.console.blocked_devices')" @click="toggleBlockBell" />
                    <Popover ref="blockBell" appendTo="body" style="min-width: 22rem">
                        <div class="flex items-center justify-between mb-2">
                            <span class="font-semibold">{{ t('web.console.blocked_devices') }}</span>
                        </div>
                        <div v-if="blockedDevices.length === 0" class="text-sm muted p-2">{{ t('web.console.blocked_empty') }}</div>
                        <div v-else class="flex flex-col gap-2">
                            <div v-for="device in blockedDevices" :key="device.id" class="flex items-center justify-between gap-3 border-b border-surface last:border-b-0 pb-2 last:pb-0">
                                <div class="min-w-0">
                                    <div class="font-medium truncate">{{ device.alias || device.hostname || device.id }}</div>
                                    <div class="text-xs muted">
                                        <template v-if="device.attempt_count > 0">
                                            {{ t('web.console.blocked_attempted', { time: (device.last_attempt_time || '').replace('T', ' ').slice(0, 19), count: device.attempt_count }) }}
                                        </template>
                                        <template v-else>{{ t('web.console.blocked_no_attempt') }}</template>
                                    </div>
                                </div>
                                <Button :label="t('web.console.unblock')" size="small" severity="secondary" outlined @click="unblockDevice(device)" />
                            </div>
                        </div>
                    </Popover>
                    <a href="https://easytier.cn" target="_blank" rel="noopener noreferrer"
                        class="p-button p-component p-button-icon-only p-button-text p-button-secondary p-button-sm"
                        :aria-label="t('web.console.documentation')" v-tooltip.bottom="t('web.console.documentation')">
                        <span class="pi pi-question-circle" aria-hidden="true"></span>
                    </a>
                    <Button :icon="themeIcon" text severity="secondary" size="small"
                        :aria-label="t('web.console.theme_mode')" v-tooltip.bottom="t('web.console.theme_mode')"
                        @click="cycleThemeMode" />
                    <Button icon="pi pi-language" text severity="secondary" size="small"
                        :aria-label="t('web.console.language')" @click="I18nUtils.toggleLanguage" />
                    <span class="topbar-divider"></span>
                    <button type="button" class="nb-avatar" @click="userMenu.toggle($event)"
                        aria-haspopup="true" aria-controls="user-menu"
                        :aria-label="t('web.console.account')" :title="userDisplayName">
                        {{ userInitial }}
                    </button>
                    <TieredMenu ref="userMenu" id="user-menu" :model="userMenuItems" popup />
                </div>
            </header>
            <main ref="mainContent" id="main-content" class="console-content"
                :class="{ 'console-content--bleed': route.name === 'controlCenter' }" tabindex="-1">
                <RouterView v-slot="{ Component }">
                    <component :is="Component" :api="api" :central-enabled="centralEnabled"
                        :key="route.name === 'networkDetail' ? String(route.params.networkId) : undefined" />
                </RouterView>
            </main>
        </div>
    </div>
</template>
