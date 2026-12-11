import type { BrowserMultiFormatReader } from '@zxing/browser'
import { extractTrackingNumbers } from './label'

/**
 * 面单条码识别。
 * 手机截图/缩略图里的条码常常只有 1-2px 宽，且外层边框会干扰二值化，
 * 直接识别容易失败。原图失败后，裁掉四周留白、放大并做黑白阈值再试一次。
 */

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.decoding = 'async'
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('图片加载失败'))
    image.src = url
  })
}

function buildVariant(
  image: HTMLImageElement,
  insetRatio: number,
  scale: number,
  threshold: number | null,
): HTMLCanvasElement | null {
  const insetX = Math.round(image.naturalWidth * insetRatio)
  const insetY = Math.round(image.naturalHeight * insetRatio)
  const sourceWidth = image.naturalWidth - insetX * 2
  const sourceHeight = image.naturalHeight - insetY * 2
  if (sourceWidth <= 0 || sourceHeight <= 0) return null

  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(sourceWidth * scale))
  canvas.height = Math.max(1, Math.round(sourceHeight * scale))
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return null

  context.imageSmoothingEnabled = scale > 1
  context.imageSmoothingQuality = 'high'
  context.drawImage(
    image,
    insetX,
    insetY,
    sourceWidth,
    sourceHeight,
    0,
    0,
    canvas.width,
    canvas.height,
  )

  if (threshold !== null) {
    const imageData = context.getImageData(0, 0, canvas.width, canvas.height)
    const pixels = imageData.data
    for (let i = 0; i < pixels.length; i += 4) {
      const gray = (pixels[i] * 299 + pixels[i + 1] * 587 + pixels[i + 2] * 114) / 1000
      const value = gray < threshold ? 0 : 255
      pixels[i] = value
      pixels[i + 1] = value
      pixels[i + 2] = value
    }
    context.putImageData(imageData, 0, 0)
  }

  return canvas
}

function tryDecode(
  reader: BrowserMultiFormatReader,
  canvas: HTMLCanvasElement | null,
): string[] {
  if (!canvas) return []
  try {
    return extractTrackingNumbers(reader.decodeFromCanvas(canvas).getText())
  } catch {
    return []
  }
}

export async function decodeTrackingNumbersFromImage(
  reader: BrowserMultiFormatReader,
  file: File,
): Promise<string[]> {
  const url = URL.createObjectURL(file)
  try {
    const image = await loadImage(url)
    if (!image.naturalWidth || !image.naturalHeight) return []

    // 高清原图通常可直接识别，先走快路径。
    try {
      const numbers = extractTrackingNumbers(
        (await reader.decodeFromImageElement(image)).getText(),
      )
      if (numbers.length > 0) return numbers
    } catch {
      // 继续尝试增强后的图片
    }

    const insetRatio = 0.02
    const croppedWidth = image.naturalWidth * (1 - insetRatio * 2)
    const scale = croppedWidth >= 1200 ? 1 : Math.min(4, 1400 / croppedWidth)

    for (const threshold of [150, null]) {
      const numbers = tryDecode(reader, buildVariant(image, insetRatio, scale, threshold))
      if (numbers.length > 0) return numbers
    }

    return []
  } finally {
    URL.revokeObjectURL(url)
  }
}
