export interface OcrProgress {
  stage: string
  ratio: number
}

const MAX_SIDE = 2000

async function prepare(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const width = Math.round(bitmap.width * scale)
  const height = Math.round(bitmap.height * scale)

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) return file

  context.filter = 'grayscale(1) contrast(1.35)'
  context.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()

  return await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob ?? file), 'image/png'))
}

export async function readReceiptText(file: Blob, onProgress?: (progress: OcrProgress) => void): Promise<string> {
  onProgress?.({ stage: 'Preparing the photo', ratio: 0.05 })
  const image = await prepare(file)

  const { createWorker } = await import('tesseract.js')
  const worker = await createWorker('eng', undefined, {
    logger: (message: { status: string; progress: number }) => {
      if (message.status === 'recognizing text') {
        onProgress?.({ stage: 'Reading the receipt', ratio: 0.2 + message.progress * 0.8 })
      } else {
        onProgress?.({ stage: 'Loading the reader', ratio: 0.05 + message.progress * 0.15 })
      }
    },
  })

  try {
    const result = await worker.recognize(image)
    return result.data.text
  } finally {
    await worker.terminate()
  }
}
