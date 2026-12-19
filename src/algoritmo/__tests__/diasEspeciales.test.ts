// AH2-075 · Días especiales: local cerrado (feriado pagado), cierre anticipado y días sin francos.
import { describe, expect, it } from 'vitest'
import { convertirInputAV2, FIN_CAJEROS_POR_DEFECTO } from '../adapter'
import { ejecutarAlgoritmo } from '../orquestador'
import { auditarEscenario } from '../auditoriaV2'
import { aEntradaB } from '../../hibrido/contrato'
import { HORAS_FRANJAS, type Colaborador, type ExcepcionSemanal, type ReglaConfigurable } from '../../types'
import {
  aplicarDemandaDiasEspeciales, avisosApoyoDiasEspeciales, diasEspecialesDeSemana, excepcionesDiasEspeciales, francosForzadosDiasEspeciales,
  reglaDeDiaEspecial, topesFrancosDiasEspeciales, type DiaEspecial,
} from '../../utils/diasEspeciales'
import type { Jornada, ResultadoSemanal } from '../types'

const LUNES = '2026-12-21'
const especiales: DiaEspecial[] = [
  { fecha: '2026-12-23', modo: 'sin_francos', sinFrancos: true },
  { fecha: '2026-12-24', modo: 'cierre_anticipado', cierrePublico: '18:00', salidaPersonal: '19:00', sinFrancos: true },
  { fecha: '2026-12-25', modo: 'cerrado', sinFrancos: false },
]
const reglas: ReglaConfigurable[] = especiales.map((d, i) => ({ ...reglaDeDiaEspecial(d), id: `r${i}`, creadaEl: '2026-12-01T00:00:00Z' }))
const necesidadBase = HORAS_FRANJAS.map(hora => {
  const h = Number(hora.slice(0, 2))
  return { hora, necesidad: Array(7).fill(h < 8 ? 0 : h < 14 ? 2 : 3) }
})
const cajeros: Colaborador[] = [
  ...[1, 2, 3, 4, 5].map(i => ({ id: `f${i}`, nombre: `Full ${i}`, tipo: 'FULL', horasSemanales: 48, activo: true }) as Colaborador),
  ...[1, 2, 3].map(i => ({ id: `p${i}`, nombre: `Part ${i}`, tipo: 'PART', horasSemanales: 30, activo: true }) as Colaborador),
]
// Full 1 tiene franco fijo el viernes (el día cerrado): ese día es su franco y no pierde jornada.
const fijos: ExcepcionSemanal[] = [{ id: 'ff1', colaboradorNombre: 'Full 1', tipo: 'franco_dia', valor: '4', descripcion: 'franco fijo viernes' }]

function preparar() {
  const esp = diasEspecialesDeSemana(reglas, LUNES)!
  const necesidad = aplicarDemandaDiasEspeciales(necesidadBase, esp)
  const excepciones = [...fijos, ...excepcionesDiasEspeciales(esp, cajeros.map(c => c.nombre))]
  const topes = topesFrancosDiasEspeciales({ esp, cajeros: cajeros.length, francosFijosCajeros: [0, 0, 0, 0, 1, 0, 0], supervisoresDeFranco: Array(7).fill(0) })
  const input = convertirInputAV2(necesidad, cajeros, [], [], excepciones, {
    cajerosFinHoraLimite: FIN_CAJEROS_POR_DEFECTO, diasCerrados: esp.cerrados, maxFrancosPorDia: topes, maxFrancosDia: Math.max(...topes),
    cierresAnticipados: esp.anticipados.map(a => ({ dia: a.dia, salida: a.salidaPersonal })),
    francoMedioCorridos: true,
  })
  return { esp, necesidad, input, topes }
}
const horas = (w: Jornada[]) => w.reduce((n, j) => n + j.bloques.reduce((m, b) => m + b.slot_fin - b.slot_inicio, 0), 0) / 2
const semanas = (r: ResultadoSemanal) => ({ ...r.jornadas_full, ...r.jornadas_part })

describe('AH2-075 · días especiales: datos de la semana', () => {
  it('resuelve la semana: cerrado, cierre anticipado y días sin francos', () => {
    const esp = diasEspecialesDeSemana(reglas, LUNES)!
    expect(esp.cerrados).toEqual([4])
    expect(esp.anticipados).toEqual([{ dia: 3, cierrePublico: '18:00', salidaPersonal: '19:00' }])
    expect(esp.sinFrancos).toEqual([2, 3])
    expect(diasEspecialesDeSemana(reglas, '2026-12-14')).toBeNull()
  })
  it('demanda: día cerrado en 0; 18:00 repite 17:30 y desde 18:30 es 0', () => {
    const { necesidad } = preparar()
    const fila = (h: string) => necesidad.find(f => f.hora === h)!.necesidad
    expect(necesidad.every(f => f.necesidad[4] === 0)).toBe(true)
    expect(fila('17:30')[3]).toBe(3)
    expect(fila('18:00')[3]).toBe(3)
    expect(fila('18:30')[3]).toBe(0)
    expect(fila('21:00')[3]).toBe(0)
    expect(fila('21:00')[2]).toBe(3) // los demás días no cambian
  })
  it('topes: francos solo en los días preferidos, repartidos parejo', () => {
    const { topes } = preparar()
    expect(topes[2]).toBe(0)
    expect(topes[3]).toBe(0)
    expect(topes[4]).toBeGreaterThanOrEqual(1) // Full 1 (franco fijo en el día cerrado)
    const pref = [0, 1, 5, 6].map(d => topes[d])
    expect(pref.reduce((a, b) => a + b, 0)).toBe(7) // 8 cajeros − 1 con franco en el día cerrado
    expect(Math.max(...pref) - Math.min(...pref)).toBeLessThanOrEqual(1)
  })
  it('avisa (sin bloquear) supervisores o eventuales cargados fuera del horario del local', () => {
    const esp = diasEspecialesDeSemana(reglas, LUNES)!
    const avisos = avisosApoyoDiasEspeciales(esp, [
      { nombre: 'Sup A', tipo: 'supervisor', horarioSemanal: ['', '', '', '13:00-22:00', '09:00-17:00', '', ''] },
      { nombre: 'Ev B', tipo: 'eventual', horarioSemanal: ['', '', '', '10:00-19:00', '', '', ''] },
    ])
    expect(avisos).toHaveLength(2)
    expect(avisos.join(' ')).toMatch(/Sup A.*después de las 19:00/)
    expect(avisos.join(' ')).toMatch(/Sup A.*cerrado/)
  })
})

describe('AH2-075 · motor A con días especiales', () => {
  const { input } = preparar()
  const r = ejecutarAlgoritmo(input)
  const ws = semanas(r)
  const id = (nombre: string) => input.colaboradores.find(c => c.nombre === nombre)!.id

  it('nadie trabaja el día cerrado', () => {
    for (const w of Object.values(ws)) expect(w[4].bloques).toEqual([])
  })
  it('FULL: con franco fijo en el día cerrado hace 48 h; el resto 40 h con su franco en un día preferido', () => {
    expect(horas(ws[id('Full 1')])).toBe(48)
    expect(ws[id('Full 1')].filter(j => !j.bloques.length).map(j => j.dia)).toEqual([4])
    for (const n of ['Full 2', 'Full 3', 'Full 4', 'Full 5']) {
      const w = ws[id(n)]
      expect(horas(w)).toBe(40)
      const francos = w.filter(j => !j.bloques.length && j.dia !== 4).map(j => j.dia)
      expect(francos).toHaveLength(1)
      expect([0, 1, 5, 6]).toContain(francos[0])
    }
  })
  it('PART: una jornada promedio menos (30 h → 25 h) y su franco en un día preferido', () => {
    for (const n of ['Part 1', 'Part 2', 'Part 3']) {
      const w = ws[id(n)]
      expect(horas(w)).toBe(25)
      const francos = w.filter(j => !j.bloques.length && j.dia !== 4).map(j => j.dia)
      expect(francos).toHaveLength(1)
      expect([0, 1, 5, 6]).toContain(francos[0])
    }
  })
  it('cierre anticipado: nadie sale después de las 19:00 ni justo a las 18:00', () => {
    for (const w of Object.values(ws)) {
      const b = w[3].bloques
      if (!b.length) continue
      const fin = b[b.length - 1].slot_fin
      expect(fin).toBeLessThanOrEqual(22)
      expect(fin).not.toBe(20)
    }
  })
  it('el validador independiente acepta la semana (sin violaciones de contrato, francos ni reglas)', () => {
    const v = auditarEscenario(input, r)
    const propias = v.violaciones.filter(x => /^(NORM_|OP_)/.test(x.codigo) && !/^OP_(COBERTURA|SUPERVISION|APERTURA)/.test(x.codigo))
    expect(propias).toEqual([])
  })
  it('el validador detecta a quien trabaja con el local cerrado o sale justo al cierre', () => {
    const malo = structuredClone(r)
    const f2 = id('Full 2')
    malo.jornadas_full[f2][4] = { ...malo.jornadas_full[f2][4], bloques: [{ slot_inicio: 4, slot_fin: 20 }] }
    const p1 = id('Part 1')
    malo.jornadas_part[p1][3] = { ...malo.jornadas_part[p1][3], bloques: [{ slot_inicio: 10, slot_fin: 20 }] }
    const codigos = auditarEscenario(input, malo).violaciones.map(x => x.codigo)
    expect(codigos).toContain('OP_DIA_CERRADO')
    expect(codigos).toContain('OP_NO_TERMINA_A')
  })
  it('viaja al motor CP-SAT sin campos «no transportables»', () => {
    const b = aEntradaB(input, '091')
    expect((b.entrada.input as Record<string, unknown>).dias_cerrados).toEqual([4])
    expect((b.entrada.input as Record<string, unknown>).cierres_anticipados).toEqual([{ dia: 3, salida: '19:00' }])
    expect(b.noTransportables).toEqual([])
  })
})

describe('AH2-075 · supervisión con días especiales', () => {
  it('no exige apertura ni supervisión con el local cerrado, y con cierre anticipado solo hasta la salida del personal', async () => {
    const { diagnosticarSupervision } = await import('../../utils/disponibilidadHabitual')
    const aux = [
      { id: 'a', nombre: 'Sup A', activo: true, horarioSemanal: ['08:00-17:00', '08:00-17:00', '08:00-17:00', '08:00-17:00', '', '08:00-17:00', '08:00-17:00'] },
      { id: 'b', nombre: 'Sup B', activo: true, horarioSemanal: ['14:00-22:30', '14:00-22:30', '14:00-22:30', '12:00-19:00', '', '14:00-22:30', '14:00-22:30'] },
    ]
    expect(diagnosticarSupervision(aux).map(h => h.dia).sort()).toEqual([3, 4, 4])
    expect(diagnosticarSupervision(aux, { local: { cerrados: [4], cierresAnticipados: [{ dia: 3, salida: '19:00' }] } })).toEqual([])
  })
})

describe('AH2-075 · quien no puede trabajar el día de cierre anticipado', () => {
  const esp = diasEspecialesDeSemana(reglas, LUNES)!
  const cajerosTarde = [{ nombre: 'Tarde', tipo: 'PART' }, { nombre: 'Normal', tipo: 'PART' }, { nombre: 'Fijo', tipo: 'PART' }]
  const exc: ExcepcionSemanal[] = [
    { id: 't1', colaboradorNombre: 'Tarde', tipo: 'no_antes_de', valor: '17:00', descripcion: 'solo tarde' },
    { id: 'f1', colaboradorNombre: 'Fijo', tipo: 'no_antes_de', valor: '17:00', descripcion: 'solo tarde' },
    { id: 'f2', colaboradorNombre: 'Fijo', tipo: 'franco_dia', valor: '0', descripcion: 'franco lunes' },
  ]
  it('le pone el franco ese día y lo explica; no toca a quien tiene franco fijo', () => {
    const f = francosForzadosDiasEspeciales(esp, cajerosTarde, exc)
    expect(f.map(x => [x.colaboradorNombre, x.tipo, x.valor, x.dias])).toEqual([['Tarde', 'franco_dia', '3', [3]]])
    expect(f[0].motivo).toMatch(/Tarde.*jueves.*franco/)
  })
  it('el motor A la deja de franco el jueves y arma su semana', () => {
    const { input } = preparar()
    const part = input.colaboradores.find(c => c.nombre === 'Part 1')!
    const extra = francosForzadosDiasEspeciales(esp, [{ nombre: 'Part 1', tipo: 'PART' }], [{ id: 'x', colaboradorNombre: 'Part 1', tipo: 'no_antes_de', valor: '17:00', descripcion: '' }])
    const conTarde = { ...input, excepciones: [...(input.excepciones ?? []), { id: 'x', colaboradorNombre: 'Part 1', tipo: 'no_antes_de' as const, valor: '17:00', descripcion: '' },
      { id: 'y', colaboradorNombre: 'Part 1', tipo: 'mananas_min' as const, valor: '0', descripcion: 'turno tarde' }, ...extra],
      max_francos_por_dia: input.max_francos_por_dia!.map((n, d) => (d === 3 ? n + 1 : n)) }
    const w = ejecutarAlgoritmo(conTarde).jornadas_part[part.id]
    expect(w[3].bloques).toEqual([])
    expect(w.filter(j => !j.bloques.length && j.dia !== 4).map(j => j.dia)).toEqual([3])
    expect(auditarEscenario(conTarde, ejecutarAlgoritmo(conTarde)).violaciones.filter(x => /^(NORM_|OP_)/.test(x.codigo) && !/^OP_(COBERTURA|SUPERVISION|APERTURA)/.test(x.codigo))).toEqual([])
  })
})

describe('AH2-080 · feriado pagado de un PART', () => {
  it('vale 5 h y lo que queda se acota a 5 días de 8 h (AH2-081): 46 h → 40 h', async () => {
    const { contratoConFeriados, FERIADO_PART_SLOTS } = await import('../contratos')
    expect(FERIADO_PART_SLOTS).toBe(10)
    const c = contratoConFeriados({ objetivoSlots: 92, maximoSlots: 92, adicional: { modo: 'exacto', maximoSlots: 92 } } as never, 1)
    expect(c.objetivoSlots).toBe(80)
    expect(c.maximoSlots).toBe(80)
    // 36 h: 31 h, entra sin acotar
    expect(contratoConFeriados({ objetivoSlots: 72, maximoSlots: 72 } as never, 1).objetivoSlots).toBe(62)
  })
})
