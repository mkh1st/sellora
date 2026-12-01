import { computed, effect, signal } from '@preact/signals'
import { en } from '../i18n/en'
import { bn } from '../i18n/bn'

export const language = signal(localStorage.getItem('sellora-language') === 'bn' ? 'bn' : 'en')
export const copy = computed(() => language.value === 'bn' ? bn : en)
export const toggleLanguage = () => { language.value = language.value === 'en' ? 'bn' : 'en' }

const systemDark = matchMedia('(prefers-color-scheme: dark)')
const savedTheme = localStorage.getItem('sellora-theme')
const manualTheme = signal(savedTheme === 'dark' || savedTheme === 'light' ? savedTheme : null)
const systemTheme = signal(systemDark.matches)
systemDark.addEventListener('change', (event) => { systemTheme.value = event.matches })
export const dark = computed(() => manualTheme.value ? manualTheme.value === 'dark' : systemTheme.value)
export const toggleTheme = () => { manualTheme.value = dark.value ? 'light' : 'dark' }

effect(() => {
  document.documentElement.lang = language.value
  localStorage.setItem('sellora-language', language.value)
})
effect(() => {
  document.documentElement.dataset.theme = dark.value ? 'dark' : 'light'
  if (manualTheme.value) localStorage.setItem('sellora-theme', manualTheme.value)
})
