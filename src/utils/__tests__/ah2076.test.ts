// AH2-076 · Prioridad de cobertura: mañanas por equidad (solo FULL) y peso de los mínimos de cajeros.
import { describe, expect, it } from 'vitest'
import { mananasPorEquidad } from '../equidadMananas'
import { pesoCoberturaDeMinimos, PESO_MINIMO_CAJEROS } from '../preferencias'
import { reglasDeTurno } from '../../algoritmo/turnos'
import { medirEquilibrio } from '../../hibrido/equilibrio'
import { faltantePonderado } from '../generacionMultiArranque'
import type { SemanaHistorial } from '../../types'

const semana = (lunes: string, mananas: Record<string, number>): SemanaHistorial => ({
  id: lunes, fechaLunes: lunes, version: 1, descripcion: '', generadoEl: `${lunes}T10:00:00Z`, horarios: [], editadoManualmente: false,
  resumenPorColaborador: Object.fromEntries(Object.entries(mananas).map(([n, m]) => [n, { mananas: m, tardes: 6 - m, cierres: 0, francos: 1 }])),
})
const cajeros = [{ nombre: 'Full A', tipo: 'FULL' }, { nombre: 'Full B', tipo: 'FULL' }, { nombre: 'Part C', tipo: 'PART' }]

describe('AH2-076 · mañanas por equidad', () => {
  it('PART nunca tiene mañanas obligatorias; FULL solo tras 2 semanas seguidas sin mañana', () => {
    const hist = [semana('2026-12-07', { 'Full A': 0, 'Full B': 0, 'Part C': 0 }), semana('2026-11-30', { 'Full A': 0, 'Full B': 2, 'Part C': 0 })]
    const e = Object.fromEntries(mananasPorEquidad(cajeros, hist, '2026-12-14').map(x => [x.colaboradorNombre, x.valor]))
    expect(e).toEqual({ 'Full A': '1', 'Full B': '0', 'Part C': '0' })
  })
  it('sin semanas guardadas no obliga a nadie', () => {
    expect(mananasPorEquidad(cajeros, [], '2026-12-14').every(x => x.valor === '0')).toBe(true)
  })
  it('con varias reglas de mañanas rige la menor (pedido de turno y equidad)', () => {
    const exc = [{ id: '1', colaboradorNombre: 'Full A', tipo: 'mananas_min' as const, valor: '1', descripcion: '' },
      { id: '2', colaboradorNombre: 'Full A', tipo: 'mananas_min' as const, valor: '0', descripcion: '' }]
    expect(reglasDeTurno(exc, 'x', 'Full A').mananas).toBe(0)
    expect(reglasDeTurno([], 'x', 'Full A').mananas).toBe(2)
  })
})

describe('AH2-076 · peso de los mínimos de cajeros', () => {
  const peso = pesoCoberturaDeMinimos([{ dia: 6, slotDesde: 22, slotHasta: 26, cantidad: 7 }])!
  it('marca con más peso solo las franjas del mínimo', () => {
    expect(peso[6].slice(22, 26)).toEqual(Array(4).fill(PESO_MINIMO_CAJEROS))
    expect(peso[6][21]).toBe(1)
    expect(peso[0][22]).toBe(1)
    expect(pesoCoberturaDeMinimos([])).toBeUndefined()
  })
  it('una media hora faltante del mínimo pesa más que una común (selección A/B y multi-arranque)', () => {
    const demanda = Array.from({ length: 7 }, () => Array(30).fill(4))
    const faltaDomingo = demanda.map((r, d) => r.map((_, s) => (d === 6 && s === 23 ? 1 : 0)))
    const faltaLunes = demanda.map((r, d) => r.map((_, s) => (d === 0 && s >= 10 && s < 12 ? 1 : 0)))
    const input = { demanda, peso_cobertura: peso } as never
    expect(medirEquilibrio(input, faltaDomingo).totalSlots).toBeGreaterThan(medirEquilibrio(input, faltaLunes).totalSlots)
    expect(faltantePonderado(faltaDomingo, peso)).toBe(PESO_MINIMO_CAJEROS / 2)
    expect(faltantePonderado(faltaLunes)).toBe(1)
  })
})
