<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Column, DataTable, InputText, Message, Select, Skeleton } from 'primevue';
import ApiClient, { type AuditEvent } from '../modules/api';

const props = defineProps<{ api: ApiClient }>();
const { t } = useI18n();

const events = ref<AuditEvent[]>([]);
const loading = ref(false);
const errorMessage = ref('');
const search = ref('');
const eventTypeFilter = ref<string>('all');

const loadEvents = async () => {
    loading.value = true;
    errorMessage.value = '';
    try {
        events.value = (await props.api.list_audit_events()) ?? [];
    } catch (e: any) {
        errorMessage.value = e?.response?.data?.message ?? t('web.console.load_failed');
    } finally {
        loading.value = false;
    }
};

onMounted(() => {
    void loadEvents();
});

const eventTypeOptions = computed(() => {
    const types = Array.from(new Set(events.value.map(e => e.event_type))).sort();
    return [
        { label: t('web.nb.all_events'), value: 'all' },
        ...types.map(type => ({ label: type, value: type })),
    ];
});

const filteredEvents = computed(() => {
    const q = search.value.trim().toLowerCase();
    return events.value.filter(ev => {
        if (eventTypeFilter.value !== 'all' && ev.event_type !== eventTypeFilter.value) return false;
        if (!q) return true;
        const haystack = `${ev.event_type} ${ev.target_type ?? ''} ${ev.target_id ?? ''} ${JSON.stringify(ev.details ?? {})}`.toLowerCase();
        return haystack.includes(q);
    });
});

const formatDetails = (details?: Record<string, unknown>) => {
    if (!details || Object.keys(details).length === 0) return [];
    return Object.entries(details).map(([key, value]) => ({
        key,
        text: `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`,
    }));
};
</script>

<template>
    <div class="console-page">
        <header class="page-heading">
            <div>
                <h1>{{ t('web.nb.audit_title') }}</h1>
                <p class="page-description">{{ t('web.nb.audit_desc') }}</p>
            </div>
        </header>

        <Message v-if="errorMessage" severity="warn" :closable="false">{{ errorMessage }}</Message>

        <section class="console-panel">
            <div class="list-toolbar">
                <div class="flex flex-wrap items-center gap-3 flex-1 min-w-0">
                    <span class="search-field">
                        <i class="pi pi-search" aria-hidden="true"></i>
                        <InputText v-model="search" :placeholder="t('web.nb.search_audit')" :aria-label="t('web.nb.search_audit')" />
                    </span>
                    <Select v-model="eventTypeFilter" :options="eventTypeOptions" optionLabel="label"
                        optionValue="value" :aria-label="t('web.nb.filter_event_type')" size="small" />
                </div>
                <div class="flex items-center gap-3">
                    <span class="table-count">{{ t('web.console.items', { count: filteredEvents.length }) }}</span>
                    <Button icon="pi pi-refresh" text severity="secondary" :aria-label="t('web.console.refresh')" :loading="loading" @click="loadEvents" />
                </div>
            </div>

            <div v-if="loading && events.length === 0" class="loading-rows">
                <Skeleton v-for="i in 4" :key="i" height="2rem" />
            </div>
            <div v-else-if="filteredEvents.length === 0" class="console-empty-state">
                <i class="pi pi-history" aria-hidden="true"></i>
                <h2>{{ search || eventTypeFilter !== 'all' ? t('web.console.no_results') : t('web.nb.audit_empty') }}</h2>
                <p v-if="!search && eventTypeFilter === 'all'">{{ t('web.nb.audit_empty_hint') }}</p>
            </div>
            <template v-else>
                <DataTable :value="filteredEvents" dataKey="id" class="console-table desktop-list" size="small" scrollable
                    :paginator="filteredEvents.length > 25" :rows="25">
                    <Column :header="t('web.nb.event_time')" style="width: 12rem">
                        <template #body="{ data }">
                            <span class="mono-value muted">{{ new Date(data.created_at * 1000).toLocaleString() }}</span>
                        </template>
                    </Column>
                    <Column :header="t('web.nb.event_type')" style="width: 14rem">
                        <template #body="{ data }">
                            <span class="nb-pill">{{ data.event_type }}</span>
                        </template>
                    </Column>
                    <Column :header="t('web.nb.event_target')" style="width: 14rem">
                        <template #body="{ data }">
                            <span class="mono-value">{{ [data.target_type, data.target_id].filter(Boolean).join(' · ') || '—' }}</span>
                        </template>
                    </Column>
                    <Column :header="t('web.nb.event_details')">
                        <template #body="{ data }">
                            <div v-if="formatDetails(data.details).length" class="flex flex-wrap gap-1.5">
                                <span v-for="entry in formatDetails(data.details)" :key="entry.key" class="nb-pill nb-pill--muted mono-value">
                                    {{ entry.text }}
                                </span>
                            </div>
                            <span v-else class="muted">—</span>
                        </template>
                    </Column>
                </DataTable>

                <div class="mobile-list">
                    <article v-for="ev in filteredEvents" :key="ev.id" class="mobile-list-item">
                        <div class="flex items-center justify-between gap-2">
                            <span class="nb-pill">{{ ev.event_type }}</span>
                            <span class="mono-value text-xs muted">{{ new Date(ev.created_at * 1000).toLocaleString() }}</span>
                        </div>
                        <div class="mono-value text-xs mt-2">{{ [ev.target_type, ev.target_id].filter(Boolean).join(' · ') || '—' }}</div>
                        <div v-if="formatDetails(ev.details).length" class="flex flex-wrap gap-1 mt-2">
                            <span v-for="entry in formatDetails(ev.details)" :key="entry.key" class="nb-pill nb-pill--muted mono-value">
                                {{ entry.text }}
                            </span>
                        </div>
                    </article>
                </div>
            </template>
        </section>
    </div>
</template>
