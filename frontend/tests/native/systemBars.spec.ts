import { afterEach, describe, expect, it, vi } from 'vitest'

const native = { value: false }
const setStyle = vi.fn(async () => {})
const setBackgroundColor = vi.fn(async () => {})

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => native.value },
  SystemBars: { setStyle: (...args: unknown[]) => setStyle(...args) },
  SystemBarsStyle: { Dark: 'DARK', Light: 'LIGHT' },
}))
vi.mock('@capacitor/status-bar', () => ({ StatusBar: { setBackgroundColor: (...args: unknown[]) => setBackgroundColor(...args) } }))

const { paintSystemBars, resolveColor } = await import('@/native/systemBars')

function fakeCanvas(pixel: [number, number, number]) {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    fillStyle: '',
    getImageData: () => ({ data: [...pixel, 255] }),
  } as never)
}

afterEach(() => {
  vi.restoreAllMocks()
  native.value = false
  setStyle.mockClear()
  setBackgroundColor.mockClear()
  document.head.innerHTML = ''
})

describe('the colour of the bars around the app', () => {
  it('resolves any CSS colour, relative ones included, to hex', () => {
    fakeCanvas([217, 119, 6])
    expect(resolveColor('oklch(from #d97706 0.25 calc(c * 0.55) h)')).toBe('#d97706')
  })

  it('falls back to the computed colour when there is no canvas, if it is already hex', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ color: '#112233' } as never)
    expect(resolveColor('#112233')).toBe('#112233')

    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ color: 'rgb(1, 2, 3)' } as never)
    expect(resolveColor('rgb(1, 2, 3)')).toBeNull()

    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ color: '' } as never)
    expect(resolveColor('nonsense')).toBeNull()
  })

  it('paints the browser theme colour with the group surface', async () => {
    document.head.innerHTML = '<meta name="theme-color" content="#1b006f">'
    fakeCanvas([40, 30, 10])

    await paintSystemBars('dark')

    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#281e0a')
    expect(setStyle).not.toHaveBeenCalled()
  })

  it('also styles the native bars in the phone app, light or dark, and survives a plugin that refuses', async () => {
    native.value = true
    fakeCanvas([250, 250, 240])
    setStyle.mockRejectedValueOnce(new Error('unsupported'))
    setBackgroundColor.mockRejectedValueOnce(new Error('edge to edge'))

    await paintSystemBars('light')
    expect(setStyle).toHaveBeenCalledWith({ style: 'LIGHT' })
    expect(setBackgroundColor).toHaveBeenCalledWith({ color: '#fafaf0' })

    await paintSystemBars('dark')
    expect(setStyle).toHaveBeenLastCalledWith({ style: 'DARK' })
  })

  it('does nothing when the colour cannot be worked out', async () => {
    native.value = true
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ color: '' } as never)

    await paintSystemBars('dark')

    expect(setStyle).not.toHaveBeenCalled()
  })
})
