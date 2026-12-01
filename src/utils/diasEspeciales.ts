/**
 * AH2-075 · Días especiales de la sucursal (decisión del propietario, 01/12/2026; todas las sucursales).
 *
 * Se cargan por FECHA en Configuración y se aplican solos en la semana que los contiene:
 *  - CERRADO (p. ej. 25/12 y 1/1): nadie trabaja. A quien su franco fijo le cae ese día, ese día es su franco; el
 *    resto tiene su franco otro día de la semana y el feriado se paga como una jornada normal sin trabajarla, así que
 *    trabaja una jornada menos (FULL: 48 h − 8 h = 40 h; PART: sus horas menos una jornada promedio = horas ÷ 6).
 *  - CIERRE ANTICIPADO (p. ej. 24/12 y 31/12, público hasta 18:00 y personal hasta 19:00): ningún cajero sale después
 *    de la salida del personal ni justo a la hora del cierre al público (a esa hora todavía hay fila); la demanda de la
 *    media hora siguiente al cierre repite la de la última media hora abierta (atender la fila) y después es cero.
 *  - SIN FRANCOS: ese día no se dan francos de cajeros (salvo franco fijo). Los francos de la semana se reparten
 *    parejo en los demás días abiertos (reemplaza al máximo de francos por día de la sucursal esa semana).
 * Supervisores y eventuales: no hay regla nueva; se usan los horarios cargados. Solo se avisa si alguno quedó cargado
 * después de la salida del personal o en un día cerrado.
 */
import type { ExcepcionSemanal, Franja, ReglaConfigurable } from '../types'
import { reglaVigenteEnSemana } from './preferencias'

export type ModoDiaEspecial = 'cerrado' | 'cierre_anticipado' | 'sin_francos'

export interface DiaEspecial {
  fecha: string
  modo: ModoDiaEspecial
  /** HH:MM, solo cierre anticipado. */
  cierrePublico?: string
  /** HH:MM, solo cierre anticipado: nadie trabaja después de esta hora. */
  salidaPersonal?: string
  /** Sin francos de cajeros ese día (siempre en «sin_francos»; opcional en cierre anticipado). */
  sinFrancos: boolean
}

export interface CierreAnticipado { dia: number; cierrePublico: string; salidaPersonal: string }

export interface DiasEspecialesSemana {
  cerrados: number[]
  anticipados: CierreAnticipado[]
  sinFrancos: number[]
  detalle: DiaEspecial[]
}

const HORA = /^([01]\d|2[0-3]):(00|30)$/
const FECHA = /^\d{4}-\d{2}-\d{2}$/
const minutos = (h: string) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3))
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

function sumarDias(fecha: string, n: number): string {
  const d = new Date(`${fecha}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/** Errores de un día especial (vacío = válido). */
export function erroresDiaEspecial(d: DiaEspecial): string[] {
  const e: string[] = []
  if (!FECHA.test(d.fecha) || Number.isNaN(Date.parse(`${d.fecha}T00:00:00Z`))) e.push('Fecha inválida.')
  if (d.modo === 'cierre_anticipado') {
    if (!d.cierrePublico || !HORA.test(d.cierrePublico)) e.push('Indicá la hora de cierre al público.')
    if (!d.salidaPersonal || !HORA.test(d.salidaPersonal)) e.push('Indicá la hora de salida del personal.')
    if (d.cierrePublico && d.salidaPersonal && HORA.test(d.cierrePublico) && HORA.test(d.salidaPersonal)) {
      if (minutos(d.salidaPersonal) < minutos(d.cierrePublico)) e.push('La salida del personal no puede ser antes del cierre al público.')
      if (minutos(d.cierrePublico) < minutos('10:00') || minutos(d.salidaPersonal) > minutos('22:30')) e.push('Horario fuera de la jornada del local.')
    }
  }
  return e
}

/** Regla configurable (se guarda en `reglas_configurables`, sin migración) a partir de un día especial. */
export function reglaDeDiaEspecial(d: DiaEspecial): Omit<ReglaConfigurable, 'id' | 'creadaEl'> {
  const fecha = `${d.fecha.slice(8, 10)}/${d.fecha.slice(5, 7)}/${d.fecha.slice(0, 4)}`
  const descripcion = d.modo === 'cerrado' ? `${fecha}: local cerrado`
    : d.modo === 'cierre_anticipado' ? `${fecha}: cierre al público ${d.cierrePublico}, salida del personal ${d.salidaPersonal}${d.sinFrancos ? ', sin francos' : ''}`
      : `${fecha}: sin francos`
  return {
    ambito: 'local', tipo: 'dia_especial', activa: true, descripcion,
    vigenciaDesde: d.fecha, vigenciaHasta: d.fecha, modoDia: d.modo, sinFrancos: d.modo === 'sin_francos' ? true : d.modo === 'cerrado' ? false : d.sinFrancos,
    ...(d.modo === 'cierre_anticipado' ? { horaDesde: d.cierrePublico, horaHasta: d.salidaPersonal } : {}),
  }
}

/** Día especial de una regla (null si no es un día especial válido). */
export function diaEspecialDeRegla(r: ReglaConfigurable): DiaEspecial | null {
  if (r.tipo !== 'dia_especial' || !r.modoDia || !r.vigenciaDesde) return null
  const d: DiaEspecial = {
    fecha: r.vigenciaDesde, modo: r.modoDia, sinFrancos: r.modoDia === 'sin_francos' || (r.modoDia === 'cierre_anticipado' && !!r.sinFrancos),
    ...(r.modoDia === 'cierre_anticipado' ? { cierrePublico: r.horaDesde, salidaPersonal: r.horaHasta } : {}),
  }
  return erroresDiaEspecial(d).length ? null : d
}

/** Días especiales activos de la semana que empieza en `lunes` (null si no hay ninguno). */
export function diasEspecialesDeSemana(reglas: ReglaConfigurable[], lunes: string): DiasEspecialesSemana | null {
  if (!FECHA.test(lunes)) return null
  const fechas = Array.from({ length: 7 }, (_, i) => sumarDias(lunes, i))
  const detalle = reglas.filter(r => r.ambito === 'local' && reglaVigenteEnSemana(r, lunes))
    .map(diaEspecialDeRegla).filter((d): d is DiaEspecial => !!d && fechas.includes(d.fecha))
    .sort((a, b) => a.fecha.localeCompare(b.fecha))
  if (!detalle.length) return null
  // Si hay dos para la misma fecha, manda el más restrictivo: cerrado > cierre anticipado > sin francos.
  const peso: Record<ModoDiaEspecial, number> = { cerrado: 3, cierre_anticipado: 2, sin_francos: 1 }
  const porDia = new Map<number, DiaEspecial>()
  for (const d of detalle) {
    const i = fechas.indexOf(d.fecha), prev = porDia.get(i)
    if (!prev || peso[d.modo] > peso[prev.modo]) porDia.set(i, { ...d, sinFrancos: d.sinFrancos || !!prev?.sinFrancos })
    else if (d.sinFrancos) prev.sinFrancos = true
  }
  const dias = [...porDia.keys()].sort((a, b) => a - b)
  return {
    cerrados: dias.filter(i => porDia.get(i)!.modo === 'cerrado'),
    anticipados: dias.filter(i => porDia.get(i)!.modo === 'cierre_anticipado')
      .map(i => ({ dia: i, cierrePublico: porDia.get(i)!.cierrePublico!, salidaPersonal: porDia.get(i)!.salidaPersonal! })),
    sinFrancos: dias.filter(i => porDia.get(i)!.modo !== 'cerrado' && porDia.get(i)!.sinFrancos),
    detalle: dias.map(i => porDia.get(i)!),
  }
}

/**
 * Demanda de la semana con los días especiales: día cerrado = 0; cierre anticipado = la media hora que empieza al
 * cierre repite la de la última media hora abierta (la fila que queda) y desde la siguiente es 0.
 */
export function aplicarDemandaDiasEspeciales(necesidad: Franja[], esp: DiasEspecialesSemana | null): Franja[] {
  if (!esp) return necesidad
  return necesidad.map(f => {
    const nec = [...f.necesidad]
    for (const d of esp.cerrados) nec[d] = 0
    for (const a of esp.anticipados) {
      const m = minutos(f.hora), cierre = minutos(a.cierrePublico)
      if (m === cierre) nec[a.dia] = necesidad.find(x => x.hora === hhmm(cierre - 30))?.necesidad[a.dia] ?? 0
      else if (m > cierre) nec[a.dia] = 0
    }
    return { ...f, necesidad: nec }
  })
}

/** Reglas por cajero que expresan el cierre anticipado (los dos motores y el validador ya las entienden por día). */
export function excepcionesDiasEspeciales(esp: DiasEspecialesSemana | null, cajeros: string[]): ExcepcionSemanal[] {
  if (!esp) return []
  return esp.anticipados.flatMap(a => cajeros.flatMap(nombre => [
    { id: `dia_especial_salida_${a.dia}_${nombre}`, colaboradorNombre: nombre, tipo: 'no_despues_de' as const, valor: a.salidaPersonal, dias: [a.dia],
      descripcion: `cierre anticipado: salida del personal ${a.salidaPersonal}` },
    { id: `dia_especial_cierre_${a.dia}_${nombre}`, colaboradorNombre: nombre, tipo: 'no_termina_a' as const, valor: a.cierrePublico, dias: [a.dia],
      descripcion: `cierre anticipado: nadie sale a las ${a.cierrePublico} (hay fila)` },
  ]))
}

/**
 * Cajeros que, por sus propias reglas, no pueden trabajar un día de cierre anticipado (p. ej. «no entra antes de las
 * 17:00» con salida del personal a las 19:00): ese día es su franco (aunque sea un día sin francos). Quien ya tiene
 * franco fijo otro día no se toca: el chequeo previo explica el conflicto.
 */
export function francosForzadosDiasEspeciales(
  esp: DiasEspecialesSemana | null,
  cajeros: Array<{ nombre: string; tipo: string }>,
  excepciones: ExcepcionSemanal[],
): Array<ExcepcionSemanal & { motivo: string }> {
  if (!esp?.anticipados.length) return []
  const out: Array<ExcepcionSemanal & { motivo: string }> = []
  for (const c of cajeros) {
    const propias = excepciones.filter(e => e.colaboradorNombre === c.nombre)
    if (propias.some(e => e.tipo === 'franco_dia' && !e.dias)) continue
    for (const a of esp.anticipados) {
      const rige = (e: ExcepcionSemanal) => !e.dias || e.dias.includes(a.dia)
      const valores = (t: ExcepcionSemanal['tipo']) => propias.filter(e => e.tipo === t && rige(e) && e.valor && HORA.test(e.valor)).map(e => minutos(e.valor!))
      const desde = Math.max(minutos('08:00'), ...valores('no_antes_de'))
      let hasta = Math.min(minutos(a.salidaPersonal), ...valores('no_despues_de'))
      if (hasta === minutos(a.cierrePublico)) hasta -= 30 // nadie sale justo al cierre al público
      const inicioMax = Math.min(hasta, ...valores('inicio_no_despues_de'))
      const minima = c.tipo === 'FULL' ? 5 * 60 : 4 * 60
      if (hasta - desde < minima || inicioMax < desde) {
        const DIAS = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo']
        out.push({ id: `dia_especial_franco_${a.dia}_${c.nombre}`, colaboradorNombre: c.nombre, tipo: 'franco_dia', valor: String(a.dia), dias: [a.dia],
          descripcion: 'cierre anticipado: sus reglas no le permiten trabajar ese día',
          motivo: `${c.nombre}: con sus reglas no le entra ninguna jornada el ${DIAS[a.dia]} (salida del personal ${a.salidaPersonal}); ese día queda de franco.` })
      }
    }
  }
  return out
}

/**
 * Tope de francos de cajeros por día en una semana con días especiales (reemplaza al máximo de la sucursal):
 *  - día cerrado: sin tope (no se reparten francos ahí: solo cuenta como franco para quien lo tiene fijo ese día);
 *  - día sin francos: solo los francos fijos de ese día;
 *  - días preferidos (el resto): los francos que faltan se reparten PAREJO contando a los supervisores de franco ese día.
 */
export function topesFrancosDiasEspeciales(e: {
  esp: DiasEspecialesSemana
  cajeros: number
  /** Cajeros con franco fijo por día. */
  francosFijosCajeros: number[]
  /** Supervisores sin presencia por día. */
  supervisoresDeFranco: number[]
}): number[] {
  const dias = [0, 1, 2, 3, 4, 5, 6]
  const fijos = (d: number) => e.francosFijosCajeros[d] ?? 0
  const cerrado = new Set(e.esp.cerrados), sin = new Set(e.esp.sinFrancos)
  const preferidos = dias.filter(d => !cerrado.has(d) && !sin.has(d))
  const topes = dias.map(d => cerrado.has(d) ? e.cajeros : sin.has(d) ? fijos(d) : 0)
  // Francos que faltan repartir: todos los cajeros menos los que ya lo tienen fijo en un día cerrado o sin francos.
  let resto = e.cajeros - dias.filter(d => cerrado.has(d) || sin.has(d)).reduce((n, d) => n + fijos(d), 0)
  if (!preferidos.length) return topes
  for (const d of preferidos) { topes[d] = fijos(d); resto -= fijos(d) }
  // Parejo por personas: cada franco va al día preferido con menos personas de franco (supervisores incluidos).
  const personas = (d: number) => topes[d] + (e.supervisoresDeFranco[d] ?? 0)
  for (; resto > 0; resto--) {
    const d = [...preferidos].sort((a, b) => personas(a) - personas(b) || topes[a] - topes[b] || a - b)[0]
    topes[d]++
  }
  return topes
}

/** Avisos (no bloquean): supervisores o eventuales cargados fuera del horario del local en un día especial. */
export function avisosApoyoDiasEspeciales(
  esp: DiasEspecialesSemana | null,
  personas: Array<{ nombre: string; horarioSemanal: string[]; tipo: 'supervisor' | 'eventual' }>,
): string[] {
  if (!esp) return []
  const DIAS = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo']
  const avisos: string[] = []
  const finDe = (h: string) => {
    const horas = h.match(/\d{1,2}:\d{2}/g) ?? []
    const ult = horas[horas.length - 1]
    return ult ? minutos(ult.padStart(5, '0')) : null
  }
  for (const p of personas) {
    for (const d of esp.cerrados) {
      if ((p.horarioSemanal[d] ?? '').trim()) avisos.push(`${p.nombre} (${p.tipo}) tiene horario cargado el ${DIAS[d]}, pero el local está cerrado.`)
    }
    for (const a of esp.anticipados) {
      const h = (p.horarioSemanal[a.dia] ?? '').trim()
      const fin = h ? finDe(h) : null
      if (fin !== null && fin > minutos(a.salidaPersonal)) avisos.push(`${p.nombre} (${p.tipo}) está cargado el ${DIAS[a.dia]} hasta después de las ${a.salidaPersonal} (salida del personal).`)
    }
  }
  return avisos
}

/**
 * Marca (para mostrar «CERRADO») los días cerrados sin trabajo que no son el franco fijo de la persona. No cambia turnos:
 * el validador y los motores reconocen el feriado por los días cerrados de la semana.
 */
export function marcarFeriados<H extends { colaboradorId: string; jornadas: Array<{ dia: number; esFranco: boolean; turnos: unknown[]; feriado?: boolean }> }>(
  horarios: H[], esp: DiasEspecialesSemana | null, francoFijoPorId: Record<string, number | undefined> = {},
): H[] {
  if (!esp?.cerrados.length) return horarios
  for (const h of horarios) for (const j of h.jornadas) {
    if (esp.cerrados.includes(j.dia) && !j.turnos.length && francoFijoPorId[h.colaboradorId] !== j.dia) j.feriado = true
  }
  return horarios
}

/** Media horas que se descuentan a un PART por cada feriado que no es su franco: una jornada promedio (horas ÷ 6). */
export const descuentoFeriadoPartSlots = (objetivoSlots: number) => Math.floor(objetivoSlots / 6 + 0.5)
