import { describe, expect, it } from 'vitest'
import { aportesCobertura } from '../aportesCobertura'
import { HORAS_FRANJAS } from '../../types'

const sin = () => Array.from({ length: 7 }, () => Array<boolean>(30).fill(false))
describe('Auditoría: aporte de cada grupo a la cobertura (cascada)', () => {
  it('reparte lo cubierto en orden cajeros → supervisores → eventuales, sin contar cajas de más', () => {
    // Necesidad: lunes 10:00–11:00 (2 franjas) con 3 cajas cada una = 6 medias horas = 3 h.
    const nec = HORAS_FRANJAS.map(h => Array(7).fill(0).map((_, d) => (d === 0 && (h === '10:00' || h === '10:30') ? 3 : 0)))
    const cajero = (id: string) => ({ colaboradorId: id, rolGeneral: 'cajero', jornadas: [{ dia: 0, esFranco: false, turnos: [{ inicio: '10:00', fin: '11:00' }], horas: 1 }] })
    const aux = sin(); aux[0][4] = true; aux[0][5] = true // 10:00 y 10:30
    const ev = sin(); ev[0][4] = true; ev[0][5] = true
    const ev2 = sin(); ev2[0][4] = true // sobra: ya hay 3 a las 10:00
    const r = aportesCobertura({ horarios: [cajero('a')] as never, cajaAux: [{ colaboradorId: 'x', nombre: 'X', slotsCajaPorDia: aux }],
      cajaEventual: [{ colaboradorId: 'e', nombre: 'E', slotsCajaPorDia: ev }, { colaboradorId: 'f', nombre: 'F', slotsCajaPorDia: ev2 }] }, nec)!
    expect(r.necesidadHoras).toBe(3)
    expect(r.cajeros).toEqual({ horas: 1, pct: 33.3 })
    expect(r.supervisores).toEqual({ horas: 1, pct: 33.3 })
    expect(r.eventuales).toEqual({ horas: 1, pct: 33.3 })
    expect(r.totalPct).toBe(100)
  })
  it('sin necesidad no informa nada', () => {
    expect(aportesCobertura({ horarios: [], cajaAux: [], cajaEventual: [] }, HORAS_FRANJAS.map(() => Array(7).fill(0)))).toBeNull()
  })
})
