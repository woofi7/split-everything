import { afterEach, describe, expect, it, vi } from 'vitest'

const recognize = vi.fn(async () => ({ data: { text: 'Coffee 3.00' } }))
const terminate = vi.fn(async () => {})
const createWorker = vi.fn(async (_lang: string, _oem: unknown, options: { logger: (message: { status: string; progress: number }) => void }) => {
  options.logger({ status: 'loading language traineddata', progress: 1 })
  options.logger({ status: 'recognizing text', progress: 0.5 })
  return { recognize, terminate }
})

vi.mock('tesseract.js', () => ({ createWorker }))

const { readReceiptText } = await import('@/import/receiptOcr')

afterEach(() => vi.unstubAllGlobals())

describe('reading a receipt photo', () => {
  it('shrinks and greys the photo, reads it on the device, and reports progress', async () => {
    const close = vi.fn()
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 4000, height: 3000, close })))
    const drawImage = vi.fn()
    const context = { filter: '', drawImage }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, done: BlobCallback) {
      done(new Blob(['png'], { type: 'image/png' }))
    })

    const stages: string[] = []
    const text = await readReceiptText(new Blob(['jpg']), (progress) => stages.push(progress.stage))

    expect(text).toBe('Coffee 3.00')
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 2000, 1500)
    expect(context.filter).toContain('grayscale')
    expect(close).toHaveBeenCalled()
    expect(stages).toEqual(['Preparing the photo', 'Loading the reader', 'Reading the receipt'])
    expect(terminate).toHaveBeenCalled()
    vi.restoreAllMocks()
  })

  it('reads the photo as it is when it cannot be drawn', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 100, height: 100, close: vi.fn() })))
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const photo = new Blob(['jpg'])

    await readReceiptText(photo)

    expect(recognize).toHaveBeenLastCalledWith(photo)
    vi.restoreAllMocks()
  })
})
