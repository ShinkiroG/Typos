import { Mark, mergeAttributes, getMarkRange, type Editor } from '@tiptap/core'
import { perNode } from '../lib'

/**
 * Referência bibliográfica presa a um trecho do texto (como um link). Passar o mouse mostra a fonte;
 * a lista inteira vai pro rodapé/descrição do vídeo.
 */
export const Reference = Mark.create({
  name: 'reference',
  inclusive: false,
  excludes: '',
  addAttributes() {
    return {
      id: { default: null, parseHTML: (el) => el.getAttribute('data-ref-id'), renderHTML: (a) => ({ 'data-ref-id': a.id }) },
      text: { default: '', parseHTML: (el) => el.getAttribute('data-ref') ?? '', renderHTML: (a) => ({ 'data-ref': a.text }) }
    }
  },
  parseHTML() {
    return [{ tag: 'span[data-ref]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { class: 'ref-mark' }), 0]
  }
})

export interface RefRange {
  from: number
  to: number
  id: string
  text: string
}

/** a referência que está nesse ponto do texto (o trecho inteiro dela) */
export function referenceAt(editor: Editor, pos: number): RefRange | null {
  const type = editor.schema.marks.reference
  const $p = editor.state.doc.resolve(pos)
  const mark = [...$p.marks(), ...($p.nodeAfter?.marks ?? [])].find((m) => m.type === type)
  if (!mark) return null
  const range = getMarkRange($p, type, mark.attrs) ?? getMarkRange(editor.state.doc.resolve(pos + 1), type, mark.attrs)
  if (!range) return null
  return { ...range, id: mark.attrs.id, text: mark.attrs.text }
}

/** os trechos com referência de um bloco, com a posição contada do começo dele */
const blockRefs = perNode((block) => {
  const out: (RefRange & { excerpt: string })[] = []
  block.descendants((node, pos) => {
    const m = node.isText && node.marks.find((x) => x.type.name === 'reference')
    if (m) out.push({ from: 1 + pos, to: 1 + pos + node.nodeSize, id: m.attrs.id, text: m.attrs.text, excerpt: node.text ?? '' })
  })
  return out
})

/** todas as referências do roteiro, na ordem (trechos vizinhos com a mesma ref viram um só) */
export function allReferences(editor: Editor) {
  const out: (RefRange & { excerpt: string; block: number })[] = []
  editor.state.doc.forEach((block, offset, index) => {
    for (const r of blockRefs(block)) {
      const from = offset + r.from
      const last = out[out.length - 1]
      if (last && last.id === r.id && last.to === from) {
        last.to = offset + r.to
        last.excerpt += r.excerpt
      } else out.push({ ...r, from, to: offset + r.to, block: index })
    }
  })
  return out
}

/** texto pronto pro rodapé / descrição do YouTube (fontes iguais aparecem uma vez) */
export function referencesText(refs: { text: string }[]) {
  const unique = [...new Set(refs.map((r) => r.text.trim()).filter(Boolean))]
  if (!unique.length) return ''
  return ['Referências:', ...unique.map((t, i) => `${i + 1}. ${t}`)].join('\n')
}
