<script setup lang="ts">
import { I18nUtils } from 'easytier-frontend-lib'
import { defineAsyncComponent, onMounted } from 'vue';
import { Toast, DynamicDialog } from 'primevue';

const isDev = import.meta.env.DEV;
const DevScenarioBar = isDev ? defineAsyncComponent(() => import('./components/DevScenarioBar.vue')) : null;

onMounted(async () => {
  await I18nUtils.loadLanguageAsync(localStorage.getItem('lang') || 'en')
});

</script>

<!-- https://flowbite.com/docs/components/sidebar/#sidebar-with-navbar -->

<template>
  <Toast position="bottom-right" />
  <DynamicDialog />

  <RouterView />
  <component :is="DevScenarioBar" v-if="isDev && DevScenarioBar" />
</template>
<style scoped>
button {
  text-align: left;
  justify-content: left;
}
</style>
