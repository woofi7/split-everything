import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core'

let probe: HTMLSpanElement | null = null
let canvas: HTMLCanvasElement | null = null

export function resolveColor(cssColor: string): string | null {
  if (typeof document === 'undefined') return null

  probe ??= Object.assign(document.createElement('span'), { hidden: true })
  if (!probe.isConnected) document.body.appendChild(probe)

  probe.style.color = ''
  probe.style.color = cssColor
  const computed = getComputedStyle(probe).color
  if (!computed) return null

  canvas ??= document.createElement('canvas')
  canvas.width = 1
  canvas.height = 1
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return /^#[0-9a-f]{6}$/i.test(computed) ? computed : null

  context.clearRect(0, 0, 1, 1)
  context.fillStyle = '#000'
  context.fillStyle = computed
  context.fillRect(0, 0, 1, 1)

  const [red, green, blue] = context.getImageData(0, 0, 1, 1).data
  return `#${[red, green, blue].map((value) => value.toString(16).padStart(2, '0')).join('')}`
}

export async function paintSystemBars(theme: 'dark' | 'light'): Promise<void> {
  const surface = resolveColor('var(--surface)')
  if (!surface) return

  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', surface)

  if (!Capacitor.isNativePlatform()) return

  try {
    await SystemBars.setStyle({ style: theme === 'dark' ? SystemBarsStyle.Dark : SystemBarsStyle.Light })
  } catch {
  }

  try {
    const { StatusBar } = await import('@capacitor/status-bar')
    await StatusBar.setBackgroundColor({ color: surface })
  } catch {
  }
}
