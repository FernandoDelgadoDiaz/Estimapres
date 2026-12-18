// src/algoritmo/contratos.ts
// #7 / #44 tramo A — Definición ÚNICA del contrato de horas que usan el motor,
// las reglas (H-P1), el validador independiente, la UI y el PDF.
//
// Conceptos (no confundir):
//   - objetivoHoras: horas semanales a cumplir por la persona (su ficha).
//   - maximoHoras:   tope del PERFIL vigente para su contrato; nunca se excede.
//   - topeHoras:     lo que el motor puede asignar = min(objetivo, máximo). No se
//                    asigna por encima de la ficha (coherente con OP_HORAS_FICHA).
//   - asignadasHoras / diferenciaHoras: resultado real y lo que falta respecto
//                    del objetivo, con su motivo si el motor no puede cumplirlo.
//
// Estado normativo: el máximo PART de 32 h es REQUISITO DE PRODUCTO / configuración
// de la sucursal (MASTER AH2-004, AH2-014), con validación jurídica PENDIENTE. El
// perfil histórico de 31 h se conserva para validar semanas generadas antes.

export type TipoContrato = 'FULL' | 'PART'

export interface PerfilHorasContrato {
  id: string
  nombre: string
  estado: 'PROPUESTO' | 'VALIDADO'
  /** Desde cuándo generó/valida el motor con este perfil (informativo). */
  desde: string
  fuente: string
  /** Tope semanal por tipo de contrato. */
  maximoHoras: Record<TipoContrato, number>
  /** Objetivo si la ficha no informa horas (o informa 0). */
  objetivoPorDefecto: Record<TipoContrato, number>
}

/** Perfil vigente: PART hasta 32 h (requisito de producto, sucursal 091). */
export const PERFIL_HORAS_VIGENTE: PerfilHorasContrato = {
  id: 'horas-2026-11-part32',
  nombre: 'PART hasta 32 h · FULL 48 h',
  estado: 'PROPUESTO',
  desde: '2026-11-15',
  fuente: 'MASTER AH2-004/AH2-014 (requisito de producto; validación jurídica pendiente, Issue #7).',
  maximoHoras: { FULL: 48, PART: 32 },
  objetivoPorDefecto: { FULL: 48, PART: 32 },
}

/** Perfil histórico: el motor limitaba PART a 31 h (62 slots) hasta este cambio. */
export const PERFIL_HORAS_HISTORICO_31: PerfilHorasContrato = {
  id: 'horas-2026-07-part31',
  nombre: 'PART hasta 31 h · FULL 48 h (motor anterior)',
  estado: 'PROPUESTO',
  desde: '2026-07-01',
  fuente: 'src/algoritmo/pasada1-fullpart.ts MAX_SLOTS_PART=62 hasta 2026-11-14.',
  maximoHoras: { FULL: 48, PART: 31 },
  objetivoPorDefecto: { FULL: 48, PART: 31 },
}

export const PERFILES_HORAS: Record<string, PerfilHorasContrato> = {
  [PERFIL_HORAS_VIGENTE.id]: PERFIL_HORAS_VIGENTE,
  [PERFIL_HORAS_HISTORICO_31.id]: PERFIL_HORAS_HISTORICO_31,
}

export type EstadoPerfilSemana = 'registrado' | 'historico' | 'desconocido'

/**
 * Perfil con el que se valida una semana guardada:
 *  - con `perfilHorasId` conocido → ese perfil ('registrado');
 *  - SIN identificador (semanas anteriores al registro) → histórico 31 h ('historico');
 *  - con un identificador DESCONOCIDO → no se adivina: se usa el vigente solo para
 *    poder mostrar algo y se marca 'desconocido' (la validación lo informa como
 *    limitación y nunca declara VALIDADO).
 */
export function resolverPerfilHorasSemana(id?: string | null): { perfil: PerfilHorasContrato; estado: EstadoPerfilSemana } {
  if (id === undefined || id === null || id === '') return { perfil: PERFIL_HORAS_HISTORICO_31, estado: 'historico' }
  const perfil = PERFILES_HORAS[id]
  return perfil ? { perfil, estado: 'registrado' } : { perfil: PERFIL_HORAS_VIGENTE, estado: 'desconocido' }
}

/** Atajo: perfil efectivo de una semana guardada (ver resolverPerfilHorasSemana). */
export function perfilHorasDeSemana(id?: string | null): PerfilHorasContrato {
  return resolverPerfilHorasSemana(id).perfil
}

/** Estado del dato de horas de la ficha. */
export type EstadoFichaHoras = 'valida' | 'faltante' | 'invalida'

export interface ContratoHoras {
  tipo: TipoContrato
  estadoFicha: EstadoFichaHoras
  /** Valor tal como vino en la ficha (para mensajes). */
  horasFicha?: unknown
  /** Horas a cumplir; null si la ficha no informa un objetivo válido. */
  objetivoHoras: number | null
  maximoHoras: number
  /** Lo que el motor puede asignar: min(objetivo, máximo), o el máximo si no hay objetivo. */
  topeHoras: number
  /** Configuración a revisar (ficha faltante, inválida, excesiva o fuera de la grilla). */
  avisos: string[]
}

const SLOTS_POR_HORA = 2

/**
 * Contrato efectivo de una persona (#7):
 *  - ficha VÁLIDA (número > 0): objetivo = ficha (a medias horas hacia abajo), nunca
 *    por encima del máximo del perfil (se avisa si la ficha lo supera);
 *  - ficha FALTANTE (sin dato) o INVÁLIDA (0, negativo, no numérico): NO se inventa un
 *    objetivo. Se planifica sin objetivo de horas, hasta el máximo del perfil, y la
 *    validación lo informa como dato a completar (bloquea la publicación).
 */
export function resolverContratoHoras(
  tipo: TipoContrato, horasFicha: unknown, perfil: PerfilHorasContrato = PERFIL_HORAS_VIGENTE,
): ContratoHoras {
  const maximo = perfil.maximoHoras[tipo]
  if (horasFicha === undefined || horasFicha === null || horasFicha === '') {
    return {
      tipo, estadoFicha: 'faltante', horasFicha, objetivoHoras: null, maximoHoras: maximo, topeHoras: maximo,
      avisos: [`La ficha no informa horas semanales: se planifica sin objetivo de horas (hasta ${maximo} h, máximo ${tipo} del perfil). Completar la ficha.`],
    }
  }
  if (typeof horasFicha !== 'number' || !Number.isFinite(horasFicha) || horasFicha <= 0) {
    return {
      tipo, estadoFicha: 'invalida', horasFicha, objetivoHoras: null, maximoHoras: maximo, topeHoras: maximo,
      avisos: [`La ficha informa «${String(horasFicha)}» horas semanales, que no es un objetivo válido: se planifica sin objetivo (hasta ${maximo} h). Corregir la ficha.`],
    }
  }
  const avisos: string[] = []
  let objetivo = Math.floor(horasFicha * SLOTS_POR_HORA) / SLOTS_POR_HORA
  if (objetivo !== horasFicha) avisos.push(`La ficha indica ${horasFicha} h; la grilla es de 30 min: se usan ${objetivo} h.`)
  if (objetivo > maximo) {
    avisos.push(`La ficha indica ${objetivo} h y el máximo ${tipo} del perfil es ${maximo} h: se planifica con ${maximo} h.`)
    objetivo = maximo
  }
  return { tipo, estadoFicha: 'valida', horasFicha, objetivoHoras: objetivo, maximoHoras: maximo, topeHoras: objetivo, avisos }
}

/** Contrato expresado en slots de 30 min para el motor. */
export interface ContratoSlots {
  /** null = sin objetivo (ficha faltante o inválida): no se fuerza ninguna cantidad de horas. */
  objetivoSlots: number | null
  maximoSlots: number
  /** AH2-071: horas adicionales PART (sigue siendo PART; jornadas de 4 a 8 h y cortada con corte ≥ 4 h). */
  minimoSlots?: number
  adicional?: { modo: 'exacto' | 'hasta'; maximoSlots: number }
  estadoFicha?: EstadoFichaHoras
}

export const aSlots = (c: ContratoHoras): ContratoSlots => ({
  objetivoSlots: c.objetivoHoras === null ? null : Math.round(c.objetivoHoras * SLOTS_POR_HORA),
  maximoSlots: Math.round(c.topeHoras * SLOTS_POR_HORA),
  estadoFicha: c.estadoFicha,
})

/** Resultado por persona: objetivo vs asignado y motivo si no se cumple. */
export interface CumplimientoHoras {
  colab_id: string
  /** Nombre visible (para regenerar avisos tras una edición). */
  nombre?: string
  tipo: TipoContrato
  estadoFicha?: EstadoFichaHoras
  /** null si la ficha no tiene un objetivo válido. */
  objetivoHoras: number | null
  maximoHoras: number
  asignadasHoras: number
  /** objetivo − asignadas (> 0 = faltan horas); null sin objetivo. */
  diferenciaHoras: number | null
  /** Máximo que permiten las restricciones duras y reglas de la persona, sin mirar cobertura. */
  factibleHoras?: number
  /**
   * AH2-020 · Cota individual exacta: máximo de horas que admiten SUS reglas con la
   * demanda en cero y el tope de francos por día relajado (la única regla compartida
   * entre PART). Si es menor que el objetivo, el objetivo es imposible para esa persona.
   * No demuestra nada sobre el óptimo global de cobertura.
   */
  cotaHoras?: number
  /**
   * AH2-020 · Estados separados (nunca se mezclan):
   *  - cumplido: la solución asigna el objetivo;
   *  - imposible-demostrado: la cota individual es menor que el objetivo;
   *  - no-encontrado: la cota lo permite, pero no se encontró una solución que lo cumpla
   *    (puede deberse a la competencia con otras personas o al límite de búsqueda);
   *  - sin-objetivo: la ficha no tiene un objetivo válido.
   */
  estadoObjetivo?: EstadoObjetivoHoras
  motivo?: string
}
export type EstadoObjetivoHoras = 'cumplido' | 'imposible-demostrado' | 'no-encontrado' | 'sin-objetivo'

export function estadoObjetivoHoras(objetivo: number | null, asignadas: number, cota?: number): EstadoObjetivoHoras {
  if (objetivo === null) return 'sin-objetivo'
  if (asignadas >= objetivo - 1e-9) return 'cumplido'
  if (cota !== undefined && cota < objetivo - 1e-9) return 'imposible-demostrado'
  return 'no-encontrado'
}

/**
 * Costo de priorizar las horas objetivo sobre la cobertura (#7, AH2-020 PROPUESTO):
 * compara el resultado real con la alternativa sin prioridad de horas (mismas reglas).
 */
export interface ImpactoPrioridadHoras {
  coberturaConPrioridadPct: number
  coberturaSinPrioridadPct: number
  faltantesConPrioridadHoras: number
  faltantesSinPrioridadHoras: number
  sobrantesConPrioridadHoras: number
  sobrantesSinPrioridadHoras: number
  /** Franjas (día, slot) que la prioridad de horas deja con más faltante. */
  franjasPeores: Array<{ dia: number; slot: number; antes: number; despues: number; pico: boolean }>
  /** Objetivo operativo de cobertura (091: 95 %). */
  coberturaObjetivoPct: number
}

/** Recalcula el cumplimiento a partir de las horas realmente asignadas (tras una edición). */
export function recalcularCumplimiento(
  previo: CumplimientoHoras[] | undefined, horasAsignadas: (id: string) => number | undefined,
): CumplimientoHoras[] | undefined {
  if (!previo) return previo
  return previo.map(c => {
    const asignadas = horasAsignadas(c.colab_id)
    if (asignadas === undefined || asignadas === c.asignadasHoras) return c
    return {
      ...c,
      asignadasHoras: asignadas,
      diferenciaHoras: c.objetivoHoras === null ? null : c.objetivoHoras - asignadas,
      factibleHoras: undefined,
      estadoObjetivo: estadoObjetivoHoras(c.objetivoHoras, asignadas, c.cotaHoras),
      motivo: 'Jornadas modificadas manualmente después de generar.',
    }
  })
}

export const PREFIJO_AVISO_HORAS = 'Horas '
/** Avisos «Horas PART (Nombre): X h de Y h objetivo. motivo» para cada objetivo no alcanzado. */
export function avisosCumplimiento(c?: CumplimientoHoras[]): string[] {
  return (c ?? []).filter(x => (x.diferenciaHoras ?? 0) > 0).map(x =>
    `${PREFIJO_AVISO_HORAS}${x.tipo} (${x.nombre ?? x.colab_id}): ${x.asignadasHoras} h de ${x.objetivoHoras} h objetivo. ${x.motivo ?? ''}`.trim())
}
/** ¿El aviso proviene del cumplimiento de horas o del impacto de su prioridad (#7)? Se regeneran tras editar. */
export function esAvisoDeHoras(a: string): boolean {
  return /^Horas (PART|FULL) \(/.test(a) || a.startsWith('Prioridad de horas PART:')
}

/**
 * AH2-075 · Feriados pagados de la semana para un cajero: días cerrados que NO son su franco fijo (a quien el franco
 * fijo le cae en el día cerrado, ese día es su franco y no pierde jornada).
 */
export function feriadosPagados(diasCerrados: readonly number[] | undefined, francoFijo: number | undefined): number {
  return (diasCerrados ?? []).filter(d => d !== francoFijo).length
}

/** AH2-080 · Horas que vale un feriado pagado para un PART: 5 h (10 medias horas), el mínimo de una jornada. Así el resto
 * de sus horas de la semana queda para los días con el local abierto. */
export const FERIADO_PART_SLOTS = 10

/** AH2-081 · Máximo de medias horas de un PART en una semana con feriados pagados (1 franco, jornadas de 8 h). */
export const maxSlotsConFeriados = (feriados: number) => 16 * Math.max(0, 7 - feriados - 1)

/** AH2-075/080 · Contrato PART con feriados pagados: 5 h menos por feriado. */
export function contratoConFeriados(c: ContratoSlots, feriados: number): ContratoSlots {
  if (!feriados || c.objetivoSlots === null) return c
  const menos = feriados * FERIADO_PART_SLOTS
  // AH2-081: lo que queda tiene que entrar en los días que puede trabajar (7 − feriados − 1 franco, jornadas de 8 h).
  const tope = maxSlotsConFeriados(feriados)
  const f = (x: number) => Math.min(tope, Math.max(0, x - menos))
  return {
    ...c,
    objetivoSlots: f(c.objetivoSlots),
    maximoSlots: f(c.maximoSlots),
    ...(c.minimoSlots !== undefined ? { minimoSlots: f(c.minimoSlots) } : {}),
    ...(c.adicional ? { adicional: { ...c.adicional, maximoSlots: f(c.adicional.maximoSlots) } } : {}),
  }
}
