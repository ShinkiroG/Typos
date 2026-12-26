import { describe, expect, it } from 'vitest'
import { projectSize } from '../montage/blocks'
import type { Format } from '../lib'

const fmt = (aspect: string) => ({ aspect }) as Format

describe('projectSize', () => {
  it('Full HD por padrão', () => {
    expect(projectSize(fmt('16:9'))).toEqual({ w: 1920, h: 1080 })
    expect(projectSize(fmt('9:16'))).toEqual({ w: 1080, h: 1920 })
  })
  it('4K com o lado menor em 2160, na proporção do formato', () => {
    expect(projectSize(fmt('16:9'), 2160)).toEqual({ w: 3840, h: 2160 })
    expect(projectSize(fmt('9:16'), 2160)).toEqual({ w: 2160, h: 3840 })
    expect(projectSize(fmt('4:5'), 2160)).toEqual({ w: 2160, h: 2700 })
  })
})
