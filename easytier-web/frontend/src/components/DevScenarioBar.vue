<script setup lang="ts">
import { ref } from 'vue';
import { devScenario, setDevScenario, type DevScenario } from '../modules/dev-mock';

const expanded = ref(false);
const options: Array<{ key: DevScenario; label: string }> = [
    { key: 'live', label: 'Live API' },
    { key: 'empty', label: 'Empty' },
    { key: 'rich', label: 'Rich Mesh' },
    { key: 'degraded', label: 'Degraded' },
    { key: 'pending', label: 'Pending' },
    { key: 'external', label: 'External' },
];
</script>

<template>
    <div class="dev-mock-dock" data-testid="dev-scenario-bar">
        <button type="button" class="dev-mock-toggle" @click="expanded = !expanded">
            <span class="dev-mock-badge">DEV</span>
            <span>{{ options.find(o => o.key === devScenario)?.label }}</span>
        </button>
        <div v-if="expanded" class="dev-mock-menu">
            <button
                v-for="opt in options"
                :key="opt.key"
                type="button"
                class="dev-mock-item"
                :class="{ 'is-active': devScenario === opt.key }"
                @click="setDevScenario(opt.key)"
            >
                {{ opt.label }}
            </button>
        </div>
    </div>
</template>

<style scoped>
.dev-mock-dock {
    position: fixed;
    bottom: 12px;
    left: 12px;
    z-index: 1200;
    display: flex;
    flex-direction: column-reverse;
    align-items: flex-start;
    gap: 6px;
}

.dev-mock-toggle {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 10px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    background: #181a1e;
    color: #f6f7f8;
    border: 1px solid #32363d;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
    cursor: pointer;
}

.dev-mock-badge {
    padding: 1px 5px;
    border-radius: 4px;
    background: rgba(16, 185, 129, 0.22);
    color: #34d399;
    font-size: 10px;
}

.dev-mock-menu {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    padding: 6px;
    border-radius: 10px;
    background: #181a1e;
    border: 1px solid #32363d;
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
}

.dev-mock-item {
    padding: 4px 9px;
    border-radius: 6px;
    font-size: 11px;
    color: #c8cdd3;
    cursor: pointer;
}

.dev-mock-item:hover {
    background: #23262b;
    color: #ffffff;
}

.dev-mock-item.is-active {
    background: rgba(16, 185, 129, 0.2);
    color: #34d399;
}
</style>
