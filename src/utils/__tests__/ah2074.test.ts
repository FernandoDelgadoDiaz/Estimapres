import { describe, expect, it } from 'vitest'
import { ejecutarPasada3 } from '../../algoritmo/pasada3-eventuales'
import { configOperativaDeReglas } from '../preferencias'
import type { InputAlgoritmo } from '../../algoritmo/types'

const grid = <T,>(v: T) => Array.from({ length: 7 }, () => Array.from({ length: 30 }, () => v))

describe('AH2-074 · ningún eventual con más caja semanal que el supervisor que menos tiene', () => {
  it('es regla general: rige sin cargar nada', () => {
    expect(configOperativaDeReglas([], '2026-11-30').eventualNoSuperaAux).toBe(true)
  })
  it('motor A: el eventual se corta en las horas del AUX con menos caja', () => {
    const deficit = grid(0); for (let s = 10; s < 20; s++) deficit[0][s] = 1
    const aux = { x: grid('PARADO'), y: grid('PARADO') }
    aux.x[1][10] = 'CAJA'; aux.x[1][11] = 'CAJA'; aux.x[1][12] = 'CAJA' // x: 1,5 h
    for (let s = 10; s < 18; s++) aux.y[2][s] = 'CAJA' // y: 4 h
    const base = { demanda: deficit, colaboradores: [], presencia_aux: {}, disponibilidad_eventual: { e: grid('CAJA') } }
    const p2 = { asignacion_aux: aux, deficit_2: deficit, auxes_activados_08_09: {}, supervisor_designado: {}, violaciones_input: [] }
    const sin = ejecutarPasada3(base as unknown as InputAlgoritmo, p2 as never)
    expect(sin.horas_caja_por_eventual.e).toBe(5)
    const con = ejecutarPasada3({ ...base, eventual_no_supera_aux: true } as unknown as InputAlgoritmo, p2 as never)
    expect(con.horas_caja_por_eventual.e).toBe(1.5)
  })
})
