<script setup>
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'

import { authApi, saveStorySession } from '@/api/story.js'
import BrandMark from '@/components/BrandMark.vue'
import { useDialogFocus } from '@/composables/useDialogFocus.js'

const props = defineProps({
  open: { type: Boolean, default: false },
  initialMode: { type: String, default: 'login' },
  expired: { type: Boolean, default: false },
})
const emit = defineEmits(['close', 'authenticated'])

const mode = ref(props.initialMode === 'password' ? 'password' : 'phone')
const submitting = ref(false)
const showPassword = ref(false)
const error = ref('')
const success = ref('')
const firstInput = ref(null)
const dialog = ref(null)
const dialogKeydown = useDialogFocus(dialog, { open: () => props.open, busy: () => submitting.value, close: () => emit('close') })
const loginForm = ref({ userName: '', password: '' })
const registerForm = ref({ phone: '', smsCode: '' })
const smsSending = ref(false)
const smsCountdown = ref(0)
let smsTimer = null

const isPasswordLogin = computed(() => mode.value === 'password')
const canSubmit = computed(() => {
  if (submitting.value) return false
  if (isPasswordLogin.value) return Boolean(loginForm.value.userName.trim() && loginForm.value.password)
  return Boolean(
    /^1[3-9]\d{9}$/.test(registerForm.value.phone.trim())
      && /^\d{6}$/.test(registerForm.value.smsCode.trim()),
  )
})

watch(() => props.initialMode, (next) => {
  mode.value = next === 'password' ? 'password' : 'phone'
})

watch(() => props.open, async (open) => {
  document.body.classList.toggle('auth-overlay-open', open)
  if (!open) return
  error.value = props.expired ? '登录状态已失效，请重新登录' : ''
  success.value = ''
  await nextTick()
  firstInput.value?.focus()
}, { immediate: true })

onBeforeUnmount(() => {
  document.body.classList.remove('auth-overlay-open')
  if (smsTimer) window.clearInterval(smsTimer)
})

function switchMode(next) {
  mode.value = next
  error.value = ''
  success.value = ''
  showPassword.value = false
  nextTick(() => firstInput.value?.focus())
}

function startSmsCountdown(seconds) {
  if (smsTimer) window.clearInterval(smsTimer)
  smsCountdown.value = Number(seconds) || 60
  smsTimer = window.setInterval(() => {
    if (smsCountdown.value <= 1) {
      smsCountdown.value = 0
      window.clearInterval(smsTimer)
      smsTimer = null
      return
    }
    smsCountdown.value -= 1
  }, 1000)
}

async function sendLoginSms() {
  const phone = registerForm.value.phone.trim()
  if (!/^1[3-9]\d{9}$/.test(phone)) {
    error.value = '请输入有效的中国大陆手机号'
    return
  }
  if (smsSending.value || smsCountdown.value > 0) return
  smsSending.value = true
  error.value = ''
  success.value = ''
  try {
    const payload = await authApi.sendStoryLoginSms(phone)
    success.value = '验证码已发送，5 分钟内有效'
    startSmsCountdown(payload.retry_after_seconds)
  } catch (requestError) {
    error.value = requestError.message || '验证码发送失败'
  } finally {
    smsSending.value = false
  }
}

async function submit() {
  if (!canSubmit.value) return
  submitting.value = true
  error.value = ''
  success.value = ''
  try {
    if (isPasswordLogin.value) {
      const payload = await authApi.login(loginForm.value.userName.trim(), loginForm.value.password)
      if (!payload.tenant_id) throw new Error('当前账号尚未加入可用租户')
      saveStorySession(payload)
      emit('authenticated', payload)
      return
    }
    const payload = await authApi.storySmsLogin(
      registerForm.value.phone.trim(),
      registerForm.value.smsCode.trim(),
    )
    if (!payload.tenant_id) throw new Error('Story 创作空间初始化失败')
    saveStorySession(payload)
    emit('authenticated', payload)
  } catch (requestError) {
    error.value = requestError.message || '登录失败'
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <Teleport to="body">
    <Transition name="auth-overlay-fade">
      <div v-if="open" class="auth-overlay" role="presentation">
        <div class="auth-overlay__backdrop" aria-hidden="true"></div>
        <section ref="dialog" class="auth-dialog" tabindex="-1" @keydown="dialogKeydown" role="dialog" aria-modal="true" aria-label="登录 Story">
          <header>
            <BrandMark />
            <button type="button" aria-label="关闭登录注册弹窗" :disabled="submitting" @click="emit('close')"><StoryCloseIcon /></button>
          </header>

          <nav aria-label="登录方式切换">
            <button :class="{ active: !isPasswordLogin }" type="button" @click="switchMode('phone')">手机号验证码</button>
            <button :class="{ active: isPasswordLogin }" type="button" @click="switchMode('password')">账号密码</button>
          </nav>

          <form @submit.prevent="submit">
            <template v-if="isPasswordLogin">
              <label>
                <span>账号或手机号</span>
                <div class="auth-field">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 21a8 8 0 0 0-16 0M12 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10Z" /></svg>
                  <input ref="firstInput" v-model="loginForm.userName" autocomplete="username" maxlength="64" placeholder="请输入账号或手机号" />
                </div>
              </label>

              <label>
                <span>密码</span>
                <div class="auth-field">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10V7a5 5 0 0 1 10 0v3M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Z" /></svg>
                  <input v-model="loginForm.password" :type="showPassword ? 'text' : 'password'" autocomplete="current-password" maxlength="128" placeholder="请输入密码" />
                  <button class="auth-field__reveal" type="button" :aria-label="showPassword ? '隐藏密码' : '显示密码'" @click="showPassword = !showPassword">
                    <svg v-if="showPassword" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3l18 18M10.7 10.7a2 2 0 0 0 2.6 2.6M9.4 5.2A10.7 10.7 0 0 1 12 5c5.5 0 9 7 9 7a16 16 0 0 1-2.1 3M6.2 6.2C4.1 7.6 3 10 3 12c0 0 3.5 7 9 7 1.1 0 2.1-.3 3-.7" /></svg>
                    <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12s3.5-7 9-7 9 7 9 7-3.5 7-9 7-9-7-9-7Z" /><circle cx="12" cy="12" r="3" /></svg>
                  </button>
                </div>
              </label>
            </template>

            <template v-else>
              <label>
                <span>手机号</span>
                <div class="auth-field"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 2h10v20H7V2Zm3 3h4M11 19h2" /></svg><input ref="firstInput" v-model="registerForm.phone" autocomplete="tel" inputmode="numeric" maxlength="11" placeholder="请输入中国大陆手机号" type="tel" /></div>
              </label>
              <label>
                <span>短信验证码</span>
                <div class="auth-field"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 5 6v5c0 4.5 2.8 8.3 7 10 4.2-1.7 7-5.5 7-10V6l-7-3Zm-3 9 2 2 4-5" /></svg><input v-model="registerForm.smsCode" autocomplete="one-time-code" inputmode="numeric" maxlength="6" placeholder="请输入 6 位验证码" /><button class="auth-field__action" type="button" :disabled="smsSending || smsCountdown > 0" @click="sendLoginSms">{{ smsCountdown > 0 ? `${smsCountdown} 秒` : (smsSending ? '发送中…' : '获取验证码') }}</button></div>
              </label>
            </template>

            <p v-if="error" class="auth-dialog__message error">{{ error }}</p>
            <p v-if="success" class="auth-dialog__message success">{{ success }}</p>

            <button class="auth-dialog__submit" :disabled="!canSubmit" type="submit">
              <span>{{ submitting ? '正在处理…' : '进入帧章' }}</span>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M14 7l5 5-5 5" /></svg>
            </button>
          </form>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>
