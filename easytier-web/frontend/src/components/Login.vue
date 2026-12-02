<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { InputText, Password, Button } from 'primevue';
import { useRouter } from 'vue-router';
import { useToast } from 'primevue/usetoast';
import { I18nUtils } from 'easytier-frontend-lib';
import { getApiBase } from "../modules/api-host"
import { useI18n } from 'vue-i18n'
import ApiClient, { Credential, RegisterData } from '../modules/api';
import { applyThemeMode, nextThemeMode, storedThemeMode, themeModeIcon, type ThemeMode } from '../modules/theme';
import Icon from '../assets/easytier.png';
const { t } = useI18n()

defineProps<{
    isRegistering: boolean;
}>();

const api = computed<ApiClient>(() => new ApiClient(getApiBase()));
const router = useRouter();
const toast = useToast();

const username = ref('');
const password = ref('');
const registerUsername = ref('');
const registerPassword = ref('');
const captcha = ref('');
const captchaSrc = computed(() => api.value.captcha_url());

const onSubmit = async () => {
    // Add your login logic here
    const credential: Credential = { username: username.value, password: password.value, };
    let ret = await api.value?.login(credential);
    if (ret.success) {
        router.push({ name: 'dashboard' });
    } else {
        toast.add({ severity: 'error', summary: 'Login Failed', detail: ret.message, life: 2000 });
    }
};

const onRegister = async () => {
    const credential: Credential = { username: registerUsername.value, password: registerPassword.value };
    const registerReq: RegisterData = { credentials: credential, captcha: captcha.value };
    let ret = await api.value?.register(registerReq);
    if (ret.success) {
        toast.add({ severity: 'success', summary: 'Register Success', detail: ret.message, life: 2000 });
        router.push({ name: 'login' });
    } else {
        toast.add({ severity: 'error', summary: 'Register Failed', detail: ret.message, life: 2000 });
    }
};

const oidcEnabled = ref(false);
const themeMode = ref<ThemeMode>(storedThemeMode());
const themeIcon = computed(() => themeModeIcon(themeMode.value));
const cycleThemeMode = () => {
    const next = nextThemeMode(themeMode.value);
    themeMode.value = next;
    applyThemeMode(next);
};

const checkOidcConfig = async () => {
    oidcEnabled.value = (await api.value.getOidcConfig()).enabled;
};

const onSsoLogin = () => {
    window.location.href = api.value.oidcLoginUrl();
};

onMounted(async () => {
    await checkOidcConfig();
});

</script>

<template>
    <div class="nb-auth-shell">
        <div class="nb-auth-controls">
            <Button :icon="themeIcon" type="button" text severity="secondary" rounded
                @click="cycleThemeMode" :aria-label="t('web.console.theme_mode')" />
            <Button icon="pi pi-language" type="button" text severity="secondary" rounded
                @click="I18nUtils.toggleLanguage" :aria-label="t('web.main.language')" />
        </div>

        <div class="nb-auth-card">
            <div class="flex items-center gap-3 mb-5">
                <img :src="Icon" alt="" class="w-9 h-9 rounded-lg" />
                <div class="min-w-0">
                    <div class="text-lg font-semibold tracking-tight leading-tight">EasyTier</div>
                    <div class="text-xs opacity-70">{{ t('web.console.console') }}</div>
                </div>
            </div>
            <h1 class="text-xl font-semibold mb-5">
                {{ isRegistering ? t('web.login.register') : t('web.login.login') }}
            </h1>

            <template v-if="!isRegistering">
                <div v-if="oidcEnabled">
                    <Button :label="t('web.login.sso_login')" type="button" class="w-full" icon="pi pi-shield"
                        @click="onSsoLogin" />
                    <div class="nb-auth-divider">OR</div>
                </div>

                <form @submit.prevent="onSubmit" class="space-y-4">
                    <div class="p-field">
                        <label for="username" class="block text-xs font-medium mb-1.5 opacity-80">{{ t('web.login.username') }}</label>
                        <InputText id="username" v-model="username" required class="w-full" />
                    </div>
                    <div class="p-field">
                        <label for="password" class="block text-xs font-medium mb-1.5 opacity-80">{{ t('web.login.password') }}</label>
                        <Password id="password" v-model="password" required toggleMask :feedback="false" />
                    </div>
                    <div class="flex flex-col gap-2 pt-1">
                        <Button :label="t('web.login.login')" type="submit" class="w-full" />
                        <Button :label="t('web.login.register')" type="button" class="w-full"
                            @click="$router.replace({ name: 'register' })" severity="secondary" outlined />
                    </div>
                </form>
            </template>

            <form v-else @submit.prevent="onRegister" class="space-y-4">
                <div class="p-field">
                    <label for="register-username" class="block text-xs font-medium mb-1.5 opacity-80">{{ t('web.login.username') }}</label>
                    <InputText id="register-username" v-model="registerUsername" required class="w-full" />
                </div>
                <div class="p-field">
                    <label for="register-password" class="block text-xs font-medium mb-1.5 opacity-80">{{ t('web.login.password') }}</label>
                    <Password id="register-password" v-model="registerPassword" required toggleMask :feedback="false" />
                </div>
                <div class="p-field">
                    <label for="captcha" class="block text-xs font-medium mb-1.5 opacity-80">{{ t('web.login.captcha') }}</label>
                    <InputText id="captcha" v-model="captcha" required class="w-full" />
                    <img :src="captchaSrc" alt="Captcha" class="mt-2 rounded border border-surface" />
                </div>
                <div class="flex flex-col gap-2 pt-1">
                    <Button :label="t('web.login.register')" type="submit" class="w-full" />
                    <Button :label="t('web.login.back_to_login')" type="button" class="w-full"
                        @click="$router.replace({ name: 'login' })" severity="secondary" outlined />
                </div>
            </form>
        </div>
    </div>
</template>

<style scoped></style>
