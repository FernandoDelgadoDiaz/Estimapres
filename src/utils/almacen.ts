// src/utils/almacen.ts
// Capa de persistencia de las capacidades configurables.
//
// Backend principal: Supabase (tablas reglas_configurables, semanas_historial,
// correcciones_manuales, aprendizajes_derivados, con RLS local_id = auth.uid()
// y usuario autenticado NO anónimo). Fallback degradado: localStorage, cuando
// Supabase no está configurado, no responde o no hay sesión. Al iniciar sesión,
// los datos locales existentes se OFRECEN para migrar a la cuenta (una vez por
// cuenta, solo hacia tablas vacías) — ver migrarDatosLocalesACuenta().
//
// Los hooks consumen esta API async y mantienen su interfaz síncrona con
// estado optimista: la UI nunca espera a la red.

import { supabase, asegurarSesion } from '../lib/supabase'
import { getSucursalActual, claveConSucursal } from './sucursal'
import type {
  ReglaConfigurable,
  SemanaHistorial,
  CorreccionManual,
  AprendizajeDerivado,
} from '../types'

export const CLAVES_ALMACEN = {
  reglas: 'aliada_reglas_configurables',
  historial: 'aliada_historial_semanas',
  correcciones: 'aliada_correcciones_manuales',
  migrado: 'aliada_migrado_a_supabase',
} as const

export const LIMITE_HISTORIAL_SEMANAS = 60 // con versionado hace falta más margen
export const LIMITE_CORRECCIONES = 300

// ==================== LOCALSTORAGE (fallback) ====================

export function leerAlmacen<T>(clave: string, porDefecto: T): T {
  try {
    const crudo = localStorage.getItem(clave)
    if (!crudo) return porDefecto
    return JSON.parse(crudo) as T
  } catch (error) {
    console.error(`Error leyendo ${clave} de localStorage:`, error)
    return porDefecto
  }
}

export function guardarAlmacen<T>(clave: string, valor: T): void {
  try {
    localStorage.setItem(clave, JSON.stringify(valor))
  } catch (error) {
    console.error(`Error guardando ${clave} en localStorage:`, error)
  }
}

// ==================== BACKEND ACTIVO ====================

let inicioPromise: Promise<string | null> | null = null

/**
 * uid del usuario autenticado o null → fallback localStorage.
 * Un null no se memoiza: tras iniciar sesión, la próxima operación de datos
 * vuelve a resolver el backend y encuentra la cuenta.
 */
async function backendUid(): Promise<string | null> {
  if (!inicioPromise) {
    const p = asegurarSesion()
    inicioPromise = p
    const uid = await p
    if (!uid) inicioPromise = null
    return uid
  }
  return inicioPromise
}

/** Invalida el cache de backend (llamar tras login/logout). */
export function invalidarCacheBackend(): void {
  inicioPromise = null
}

export async function backendActivo(): Promise<'supabase' | 'local'> {
  return (await backendUid()) ? 'supabase' : 'local'
}

// ==================== COLA DE SINCRONIZACIÓN (reintentos) ====================
// Cuando una escritura a Supabase falla, el dato YA quedó en localStorage:
// no se pierde nada. La operación se encola y se reintenta automáticamente
// cada 30s hasta lograrlo. La UI puede mostrar "guardado localmente,
// sincronizando…" escuchando el evento 'aliada-sync'.

interface OpPendiente {
  clave: string // dedup: la misma entidad reemplaza su reintento anterior
  ejecutar: () => Promise<boolean> // true = sincronizado
}

const colaSync: OpPendiente[] = []
let timerSync: ReturnType<typeof setInterval> | null = null
const INTERVALO_REINTENTO_MS = 30_000

export function pendientesSincronizacion(): number {
  return colaSync.length
}

function emitirEstadoSync(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('aliada-sync', { detail: { pendientes: colaSync.length } }))
}

function encolarReintento(clave: string, ejecutar: () => Promise<boolean>): void {
  const idx = colaSync.findIndex(op => op.clave === clave)
  if (idx >= 0) colaSync[idx] = { clave, ejecutar }
  else colaSync.push({ clave, ejecutar })
  emitirEstadoSync()
  if (!timerSync && typeof window !== 'undefined') {
    timerSync = setInterval(() => { void procesarColaSync() }, INTERVALO_REINTENTO_MS)
  }
}

let procesandoCola = false

async function procesarColaSync(): Promise<void> {
  if (procesandoCola) return
  procesandoCola = true
  for (const op of [...colaSync].reverse()) {
    try {
      if (await op.ejecutar()) {
        const indice = colaSync.indexOf(op)
        if (indice >= 0) colaSync.splice(indice, 1)
      }
    } catch {
      // sigue pendiente, se reintenta en el próximo ciclo
    }
  }
  procesandoCola = false
  emitirEstadoSync()
  if (colaSync.length === 0 && timerSync) {
    clearInterval(timerSync)
    timerSync = null
  }
}

// ==================== MAPEOS FILA ↔ TIPO ====================

interface FilaRegla {
  id: string
  tipo: 'colaborador' | 'general'
  colaborador_nombre: string | null
  parametros: Record<string, unknown>
  activa: boolean
  sucursal_id?: string
  fecha_desde: string | null
  fecha_hasta: string | null
  descripcion: string
  created_at: string
}

function reglaAFila(r: ReglaConfigurable): Omit<FilaRegla, 'created_at'> {
  return {
    id: r.id,
    tipo: r.ambito === 'local' ? 'general' : 'colaborador',
    colaborador_nombre: r.colaboradorNombre ?? null,
    parametros: {
      tipo: r.tipo,
      dia: r.dia,
      hora: r.hora,
      horaDesde: r.horaDesde,
      horaHasta: r.horaHasta,
      cantidad: r.cantidad,
      ...(r.turno ? { turno: r.turno } : {}), // AH2-056: pedido de turno (jsonb, sin migración)
      ...(r.modoHoras ? { modoHoras: r.modoHoras } : {}), // AH2-071: horas adicionales PART
      ...(r.modoDia ? { modoDia: r.modoDia, sinFrancos: !!r.sinFrancos } : {}), // AH2-075: días especiales (jsonb, sin migración)
    },
    activa: r.activa,
    sucursal_id: getSucursalActual(),
    fecha_desde: r.vigenciaDesde ?? null,
    fecha_hasta: r.vigenciaHasta ?? null,
    descripcion: r.descripcion,
  }
}

export function filaARegla(f: FilaRegla): ReglaConfigurable {
  const p = f.parametros ?? {}
  return {
    id: f.id,
    ambito: f.tipo === 'general' ? 'local' : 'colaborador',
    tipo: p.tipo as ReglaConfigurable['tipo'],
    colaboradorNombre: f.colaborador_nombre ?? undefined,
    dia: p.dia as number | undefined,
    hora: p.hora as string | undefined,
    horaDesde: p.horaDesde as string | undefined,
    horaHasta: p.horaHasta as string | undefined,
    cantidad: p.cantidad as number | undefined,
    ...(p.turno ? { turno: p.turno as ReglaConfigurable['turno'] } : {}),
    ...(p.modoHoras ? { modoHoras: p.modoHoras as ReglaConfigurable['modoHoras'] } : {}),
    ...(p.modoDia ? { modoDia: p.modoDia as ReglaConfigurable['modoDia'], sinFrancos: !!p.sinFrancos } : {}),
    vigenciaDesde: f.fecha_desde ?? undefined,
    vigenciaHasta: f.fecha_hasta ?? undefined,
    activa: f.activa,
    descripcion: f.descripcion,
    creadaEl: f.created_at,
  }
}

interface FilaSemana {
  id: string
  lunes_fecha: string
  version: number
  horario_completo: Record<string, unknown>
  metricas: Record<string, unknown>
  sucursal_id?: string
  created_at: string
}

/** Exportada para pruebas de persistencia (#7). */
export function semanaAFila(s: SemanaHistorial): Omit<FilaSemana, 'created_at'> {
  return {
    id: s.id,
    lunes_fecha: s.fechaLunes,
    version: s.version,
    horario_completo: {
      descripcion: s.descripcion,
      generadoEl: s.generadoEl,
      modificadoEl: s.modificadoEl,
      horarios: s.horarios,
      editadoManualmente: s.editadoManualmente,
      cajaAux: s.cajaAux,
      cajaEventual: s.cajaEventual,
      configOperativa: s.configOperativa,
      disponibilidadSemana: s.disponibilidadSemana,
      antecedenteDomingo: s.antecedenteDomingo,
      eventualesFijos: s.eventualesFijos,
      perfilHorasId: s.perfilHorasId,
      cumplimientoHoras: s.cumplimientoHoras,
      hibrido: s.hibrido,
      condicionesSupervisor: s.condicionesSupervisor,
      generacion: s.generacion, // #7 · AH2-020 (jsonb existente, sin migración)
      ausencias: s.ausencias, // AH2-057 (jsonb existente, sin migración)
      contingencia: s.contingencia,
    },
    metricas: {
      resumenPorColaborador: s.resumenPorColaborador,
      coberturaFranjas: s.coberturaFranjas,
      faltantesFranjas: s.faltantesFranjas,
      porcentajeCobertura: s.porcentajeCobertura,
      necesidadFranjas: s.necesidadFranjas,
    },
    sucursal_id: getSucursalActual(),
  }
}

/** Exportada para pruebas de persistencia (#7). */
export function filaASemana(f: FilaSemana): SemanaHistorial {
  const h = f.horario_completo ?? {}
  const m = f.metricas ?? {}
  return {
    id: f.id,
    fechaLunes: f.lunes_fecha,
    version: f.version ?? 1,
    descripcion: (h.descripcion as string) ?? `Semana del ${f.lunes_fecha}`,
    generadoEl: (h.generadoEl as string) ?? f.created_at,
    modificadoEl: h.modificadoEl as string | undefined,
    horarios: (h.horarios as SemanaHistorial['horarios']) ?? [],
    editadoManualmente: (h.editadoManualmente as boolean) ?? false,
    cajaAux: h.cajaAux as SemanaHistorial['cajaAux'],
    cajaEventual: h.cajaEventual as SemanaHistorial['cajaEventual'],
    configOperativa: h.configOperativa as SemanaHistorial['configOperativa'],
    disponibilidadSemana: h.disponibilidadSemana as SemanaHistorial['disponibilidadSemana'],
    antecedenteDomingo: h.antecedenteDomingo as SemanaHistorial['antecedenteDomingo'],
    eventualesFijos: h.eventualesFijos as string[] | undefined,
    perfilHorasId: h.perfilHorasId as string | undefined,
    cumplimientoHoras: h.cumplimientoHoras as SemanaHistorial['cumplimientoHoras'],
    generacion: h.generacion as SemanaHistorial['generacion'],
    hibrido: h.hibrido as SemanaHistorial['hibrido'],
    condicionesSupervisor: h.condicionesSupervisor as SemanaHistorial['condicionesSupervisor'],
    ausencias: h.ausencias as SemanaHistorial['ausencias'],
    contingencia: h.contingencia as SemanaHistorial['contingencia'],
    resumenPorColaborador: (m.resumenPorColaborador as SemanaHistorial['resumenPorColaborador']) ?? {},
    coberturaFranjas: m.coberturaFranjas as number[][] | undefined,
    faltantesFranjas: m.faltantesFranjas as number[][] | undefined,
    porcentajeCobertura: m.porcentajeCobertura as number | undefined,
    necesidadFranjas: m.necesidadFranjas as number[][] | undefined,
  }
}

interface FilaCorreccion {
  id: string
  semana_id: string | null
  colaborador_nombre: string
  dia: number
  antes: CorreccionManual['antes']
  despues: CorreccionManual['despues']
  sucursal_id?: string
  created_at: string
}

function correccionAFila(c: CorreccionManual): Omit<FilaCorreccion, 'created_at'> {
  return {
    id: c.id,
    semana_id: c.semanaId || null,
    colaborador_nombre: c.colaboradorNombre,
    dia: c.dia,
    antes: c.antes,
    despues: c.despues,
    sucursal_id: getSucursalActual(),
  }
}

function filaACorreccion(f: FilaCorreccion): CorreccionManual {
  return {
    id: f.id,
    fecha: f.created_at,
    semanaId: f.semana_id ?? '',
    colaboradorNombre: f.colaborador_nombre,
    dia: f.dia,
    antes: f.antes,
    despues: f.despues,
  }
}

// ==================== NORMALIZACIÓN (datos legacy) ====================

function normalizarSemana(s: SemanaHistorial): SemanaHistorial {
  return { ...s, version: s.version ?? 1 }
}

// ==================== REGLAS ====================

export async function cargarReglas(): Promise<ReglaConfigurable[]> {
  const uid = await backendUid()
  if (!uid || !supabase) return leerAlmacen<ReglaConfigurable[]>(claveConSucursal(CLAVES_ALMACEN.reglas), [])
  const { data, error } = await supabase
    .from('reglas_configurables')
    .select('*')
    .eq('sucursal_id', getSucursalActual())
    .order('created_at', { ascending: true })
  if (error) {
    console.error('Error cargando reglas de Supabase:', error.message)
    return leerAlmacen<ReglaConfigurable[]>(claveConSucursal(CLAVES_ALMACEN.reglas), [])
  }
  return (data as FilaRegla[]).map(filaARegla)
}

export async function guardarRegla(regla: ReglaConfigurable): Promise<void> {
  const uid = await backendUid()
  if (!uid || !supabase) {
    const todas = leerAlmacen<ReglaConfigurable[]>(claveConSucursal(CLAVES_ALMACEN.reglas), [])
    const idx = todas.findIndex(r => r.id === regla.id)
    if (idx >= 0) todas[idx] = regla
    else todas.push(regla)
    guardarAlmacen(claveConSucursal(CLAVES_ALMACEN.reglas), todas)
    return
  }
  const { error } = await supabase.from('reglas_configurables').upsert(reglaAFila(regla))
  if (error) {
    console.warn('Regla guardada localmente; reintentando sync con Supabase:', error.message)
    const todas = leerAlmacen<ReglaConfigurable[]>(claveConSucursal(CLAVES_ALMACEN.reglas), [])
    const idx = todas.findIndex(r => r.id === regla.id)
    if (idx >= 0) todas[idx] = regla
    else todas.push(regla)
    guardarAlmacen(claveConSucursal(CLAVES_ALMACEN.reglas), todas)
    encolarReintento(`regla:${regla.id}`, async () => {
      if (!supabase) return false
      const { error: err } = await supabase.from('reglas_configurables').upsert(reglaAFila(regla))
      return !err
    })
  }
}

export async function eliminarReglaRemota(id: string): Promise<void> {
  const uid = await backendUid()
  if (!uid || !supabase) {
    const todas = leerAlmacen<ReglaConfigurable[]>(claveConSucursal(CLAVES_ALMACEN.reglas), [])
    guardarAlmacen(claveConSucursal(CLAVES_ALMACEN.reglas), todas.filter(r => r.id !== id))
    return
  }
  const { error } = await supabase.from('reglas_configurables').delete().eq('id', id)
  if (error) console.error('Error eliminando regla en Supabase:', error.message)
}

export async function reemplazarReglas(reglas: ReglaConfigurable[]): Promise<void> {
  const uid = await backendUid()
  if (!uid || !supabase) {
    guardarAlmacen(claveConSucursal(CLAVES_ALMACEN.reglas), reglas)
    return
  }
  const { error: errDel } = await supabase.from('reglas_configurables').delete().eq('local_id', uid).eq('sucursal_id', getSucursalActual())
  if (errDel) console.error('Error limpiando reglas en Supabase:', errDel.message)
  if (reglas.length > 0) {
    const { error } = await supabase.from('reglas_configurables').insert(reglas.map(reglaAFila))
    if (error) console.error('Error importando reglas a Supabase:', error.message)
  }
}

// ==================== HISTORIAL ====================

export async function cargarHistorial(): Promise<SemanaHistorial[]> {
  const uid = await backendUid()
  if (!uid || !supabase) {
    return leerAlmacen<SemanaHistorial[]>(claveConSucursal(CLAVES_ALMACEN.historial), []).map(normalizarSemana)
  }
  const { data, error } = await supabase
    .from('semanas_historial')
    .select('*')
    .eq('sucursal_id', getSucursalActual())
    .order('lunes_fecha', { ascending: true })
    .order('version', { ascending: true })
    .limit(LIMITE_HISTORIAL_SEMANAS)
  if (error) {
    console.error('Error cargando historial de Supabase:', error.message)
    return leerAlmacen<SemanaHistorial[]>(claveConSucursal(CLAVES_ALMACEN.historial), []).map(normalizarSemana)
  }
  return (data as FilaSemana[]).map(filaASemana)
}

export async function guardarSemana(semana: SemanaHistorial): Promise<void> {
  // Siempre respaldar en localStorage (aunque Supabase esté activo): así el
  // último horario generado sobrevive sin conexión y al cerrar la pantalla.
  const todas = leerAlmacen<SemanaHistorial[]>(claveConSucursal(CLAVES_ALMACEN.historial), []).map(normalizarSemana)
  const idx = todas.findIndex(s => s.id === semana.id)
  if (idx >= 0) todas[idx] = semana
  else todas.push(semana)
  guardarAlmacen(claveConSucursal(CLAVES_ALMACEN.historial), todas.slice(-LIMITE_HISTORIAL_SEMANAS))

  const uid = await backendUid()
  if (!uid || !supabase) return
  const { error } = await supabase.from('semanas_historial').upsert(semanaAFila(semana))
  if (error) {
    console.warn('Semana guardada localmente; reintentando sync con Supabase:', error.message)
    encolarReintento(`semana:${semana.id}`, async () => {
      if (!supabase) return false
      const { error: err } = await supabase.from('semanas_historial').upsert(semanaAFila(semana))
      return !err
    })
  }
}

export async function eliminarSemanaRemota(id: string): Promise<void> {
  const uid = await backendUid()
  if (!uid || !supabase) {
    const todas = leerAlmacen<SemanaHistorial[]>(claveConSucursal(CLAVES_ALMACEN.historial), [])
    guardarAlmacen(claveConSucursal(CLAVES_ALMACEN.historial), todas.filter(s => s.id !== id))
    return
  }
  const { error } = await supabase.from('semanas_historial').delete().eq('id', id)
  if (error) console.error('Error eliminando semana en Supabase:', error.message)
}

export async function reemplazarHistorial(semanas: SemanaHistorial[]): Promise<void> {
  const uid = await backendUid()
  if (!uid || !supabase) {
    guardarAlmacen(claveConSucursal(CLAVES_ALMACEN.historial), semanas)
    return
  }
  const { error: errDel } = await supabase.from('semanas_historial').delete().eq('local_id', uid).eq('sucursal_id', getSucursalActual())
  if (errDel) console.error('Error limpiando historial en Supabase:', errDel.message)
  if (semanas.length > 0) {
    const { error } = await supabase.from('semanas_historial').insert(semanas.map(semanaAFila))
    if (error) console.error('Error importando historial a Supabase:', error.message)
  }
}

// ==================== CORRECCIONES ====================

export async function cargarCorrecciones(): Promise<CorreccionManual[]> {
  const uid = await backendUid()
  if (!uid || !supabase) return leerAlmacen<CorreccionManual[]>(claveConSucursal(CLAVES_ALMACEN.correcciones), [])
  const { data, error } = await supabase
    .from('correcciones_manuales')
    .select('*')
    .eq('sucursal_id', getSucursalActual())
    .order('created_at', { ascending: true })
    .limit(LIMITE_CORRECCIONES)
  if (error) {
    console.error('Error cargando correcciones de Supabase:', error.message)
    return leerAlmacen<CorreccionManual[]>(claveConSucursal(CLAVES_ALMACEN.correcciones), [])
  }
  return (data as FilaCorreccion[]).map(filaACorreccion)
}

export async function guardarCorreccion(c: CorreccionManual): Promise<void> {
  const uid = await backendUid()
  if (!uid || !supabase) {
    const todas = leerAlmacen<CorreccionManual[]>(claveConSucursal(CLAVES_ALMACEN.correcciones), [])
    todas.push(c)
    guardarAlmacen(claveConSucursal(CLAVES_ALMACEN.correcciones), todas.slice(-LIMITE_CORRECCIONES))
    return
  }
  const { error } = await supabase.from('correcciones_manuales').upsert(correccionAFila(c))
  if (error) {
    console.warn('Corrección guardada localmente; reintentando sync con Supabase:', error.message)
    // Asegurar copia local (el camino Supabase no la escribía)
    const todas = leerAlmacen<CorreccionManual[]>(claveConSucursal(CLAVES_ALMACEN.correcciones), [])
    if (!todas.some(x => x.id === c.id)) {
      todas.push(c)
      guardarAlmacen(claveConSucursal(CLAVES_ALMACEN.correcciones), todas.slice(-LIMITE_CORRECCIONES))
    }
    encolarReintento(`correccion:${c.id}`, async () => {
      if (!supabase) return false
      const { error: err } = await supabase.from('correcciones_manuales').upsert(correccionAFila(c))
      return !err
    })
  }
}

export async function eliminarCorreccionesRemotas(ids: string[]): Promise<void> {
  if (ids.length === 0) return
  const uid = await backendUid()
  if (!uid || !supabase) {
    const set = new Set(ids)
    const todas = leerAlmacen<CorreccionManual[]>(claveConSucursal(CLAVES_ALMACEN.correcciones), [])
    guardarAlmacen(claveConSucursal(CLAVES_ALMACEN.correcciones), todas.filter(c => !set.has(c.id)))
    return
  }
  const { error } = await supabase.from('correcciones_manuales').delete().in('id', ids)
  if (error) console.error('Error eliminando correcciones en Supabase:', error.message)
}

export async function reemplazarCorrecciones(correcciones: CorreccionManual[]): Promise<void> {
  const uid = await backendUid()
  if (!uid || !supabase) {
    guardarAlmacen(claveConSucursal(CLAVES_ALMACEN.correcciones), correcciones)
    return
  }
  const { error: errDel } = await supabase.from('correcciones_manuales').delete().eq('local_id', uid).eq('sucursal_id', getSucursalActual())
  if (errDel) console.error('Error limpiando correcciones en Supabase:', errDel.message)
  if (correcciones.length > 0) {
    const { error } = await supabase.from('correcciones_manuales').insert(correcciones.map(correccionAFila))
    if (error) console.error('Error importando correcciones a Supabase:', error.message)
  }
}

// ==================== APRENDIZAJES DERIVADOS (materialización) ====================

/**
 * Resincroniza la tabla aprendizajes_derivados con el set derivado actual.
 * La fuente de verdad son las correcciones; esto materializa el resultado
 * para inspección externa y futuros consumidores server-side.
 */
export async function sincronizarAprendizajes(aprendizajes: AprendizajeDerivado[]): Promise<void> {
  const uid = await backendUid()
  if (!uid || !supabase) return // en modo local se derivan al vuelo, no se materializan
  const { error: errDel } = await supabase.from('aprendizajes_derivados').delete().eq('local_id', uid).eq('sucursal_id', getSucursalActual())
  if (errDel) {
    console.error('Error limpiando aprendizajes en Supabase:', errDel.message)
    return
  }
  if (aprendizajes.length === 0) return
  const filas = aprendizajes.map(a => ({
    colaborador_nombre: a.colaboradorNombre,
    tipo: a.direccion,
    parametros: { dia: a.dia, valor: a.valor, correccionIds: a.correccionIds, descripcion: a.descripcion },
    fuerza: a.evidencias,
    sucursal_id: getSucursalActual(),
  }))
  const { error } = await supabase.from('aprendizajes_derivados').insert(filas)
  if (error) console.error('Error guardando aprendizajes en Supabase:', error.message)
}

// ==================== MIGRACIÓN localStorage → CUENTA ====================
// Al iniciar sesión, si el dispositivo tiene datos locales (de una sesión
// anónima anterior o de trabajar sin conexión) la app OFRECE migrarlos a la
// cuenta. La migración es por cuenta (flag por uid) y solo hacia tablas
// vacías, para no pisar datos que la cuenta ya tenga de otro dispositivo.

export interface ResumenDatosLocales {
  reglas: number
  semanas: number
  correcciones: number
}

export function resumenDatosLocales(): ResumenDatosLocales {
  return {
    reglas: leerAlmacen<ReglaConfigurable[]>(CLAVES_ALMACEN.reglas, []).length,
    semanas: leerAlmacen<SemanaHistorial[]>(CLAVES_ALMACEN.historial, []).length,
    correcciones: leerAlmacen<CorreccionManual[]>(CLAVES_ALMACEN.correcciones, []).length,
  }
}

export type ResultadoMigracion = 'migrado' | 'sin_datos' | 'ya_migrado' | 'cuenta_con_datos' | 'sin_conexion'

export async function migrarDatosLocalesACuenta(): Promise<ResultadoMigracion> {
  invalidarCacheBackend()
  const uid = await backendUid()
  if (!uid || !supabase) return 'sin_conexion'

  const flag = `${CLAVES_ALMACEN.migrado}::${uid}`
  if (localStorage.getItem(flag)) return 'ya_migrado'

  const reglas = leerAlmacen<ReglaConfigurable[]>(CLAVES_ALMACEN.reglas, [])
  const historial = leerAlmacen<SemanaHistorial[]>(CLAVES_ALMACEN.historial, []).map(normalizarSemana)
  const correcciones = leerAlmacen<CorreccionManual[]>(CLAVES_ALMACEN.correcciones, [])

  if (reglas.length === 0 && historial.length === 0 && correcciones.length === 0) {
    localStorage.setItem(flag, new Date().toISOString())
    return 'sin_datos'
  }

  // Solo migrar hacia una cuenta sin datos (no pisar lo que ya tenga)
  const { count: countReglas } = await supabase
    .from('reglas_configurables')
    .select('id', { count: 'exact', head: true })
    .eq('sucursal_id', getSucursalActual())
  const { count: countSemanas } = await supabase
    .from('semanas_historial')
    .select('id', { count: 'exact', head: true })
    .eq('sucursal_id', getSucursalActual())

  if ((countReglas ?? 0) > 0 || (countSemanas ?? 0) > 0) {
    localStorage.setItem(flag, new Date().toISOString())
    return 'cuenta_con_datos'
  }

  if (reglas.length > 0) {
    await supabase.from('reglas_configurables').insert(reglas.map(reglaAFila))
  }
  if (historial.length > 0) {
    await supabase.from('semanas_historial').insert(historial.map(semanaAFila))
  }
  if (correcciones.length > 0) {
    await supabase.from('correcciones_manuales').insert(correcciones.map(correccionAFila))
  }
  localStorage.setItem(flag, new Date().toISOString())
  return 'migrado'
}

// ==================== EXPORT / IMPORT ====================

export interface ExporteConfiguracion {
  formato: 'aliada-backup'
  version: 1
  exportadoEl: string
  reglas: ReglaConfigurable[]
  historial: SemanaHistorial[]
  correcciones: CorreccionManual[]
}

export async function exportarConfiguracion(): Promise<ExporteConfiguracion> {
  const [reglas, historial, correcciones] = await Promise.all([
    cargarReglas(),
    cargarHistorial(),
    cargarCorrecciones(),
  ])
  return {
    formato: 'aliada-backup',
    version: 1,
    exportadoEl: new Date().toISOString(),
    reglas,
    historial,
    correcciones,
  }
}

export function validarExporte(datos: unknown): datos is ExporteConfiguracion {
  if (!datos || typeof datos !== 'object') return false
  const d = datos as Partial<ExporteConfiguracion>
  return (
    d.formato === 'aliada-backup' &&
    Array.isArray(d.reglas) &&
    Array.isArray(d.historial) &&
    Array.isArray(d.correcciones)
  )
}

// ==================== ROSTER (cajeros / auxiliares / eventuales) ====================
// Las cuentas leen su roster de Supabase. El modo sin Supabase conserva
// su roster de dispositivo en localStorage. Las altas, bajas y ediciones
// de una cuenta usan la cola de reintentos de la sesión.

import type { Colaborador, Auxiliar, Eventual } from '../types'

export const CLAVES_ROSTER = {
  cajero: 'cajeros_colaboradores',
  auxiliar: 'aliada_auxiliares',
  eventual: 'aliada_eventuales',
} as const

export type GrupoRoster = keyof typeof CLAVES_ROSTER

interface FilaRoster {
  id: string
  grupo: GrupoRoster
  nombre: string
  tipo: string | null
  horas_semanales: number | null
  horario_semanal: unknown
  sector: string | null
  activo: boolean
  sucursal_id?: string
}

type ItemRoster = Colaborador | Auxiliar | Eventual

function itemAFilaRoster(grupo: GrupoRoster, item: ItemRoster): FilaRoster {
  const c = item as Partial<Colaborador> & Partial<Auxiliar> & Partial<Eventual>
  return {
    id: item.id,
    grupo,
    nombre: item.nombre,
    tipo: grupo === 'cajero' ? (c.tipo ?? null) : null,
    horas_semanales: (grupo === 'eventual' ? c.maxHorasSemanales : c.horasSemanales) ?? null,
    horario_semanal: grupo === 'cajero' ? null : (c.horarioSemanal ?? []),
    sector: grupo === 'eventual' ? (c.sector ?? '') : null,
    activo: item.activo,
    sucursal_id: getSucursalActual(),
  }
}

/** Exportada para pruebas de carga del roster (#7). */
export function filaAItemRoster(grupo: GrupoRoster, f: FilaRoster): ItemRoster {
  if (grupo === 'cajero') {
    return {
      id: f.id,
      nombre: f.nombre,
      tipo: (f.tipo as Colaborador['tipo']) ?? 'FULL',
      // #7: un PART sin horas registradas queda SIN dato (antes se asumían 48 h en
      // silencio). FULL conserva 48 h: su contrato es fijo y no cambia en #7.
      horasSemanales: f.horas_semanales ?? ((f.tipo ?? 'FULL') === 'FULL' ? 48 : undefined),
      activo: f.activo,
    }
  }
  const horario = Array.isArray(f.horario_semanal) ? (f.horario_semanal as string[]) : ['', '', '', '', '', '', '']
  if (grupo === 'auxiliar') {
    return { id: f.id, nombre: f.nombre, horarioSemanal: horario, activo: f.activo,
      ...(f.horas_semanales != null ? { horasSemanales: f.horas_semanales } : {}) }
  }
  return { id: f.id, nombre: f.nombre, sector: f.sector ?? '', horarioSemanal: horario, activo: f.activo,
    ...(f.horas_semanales != null ? { maxHorasSemanales: f.horas_semanales } : {}) }
}

// Cache de carga por grupo: los hooks del mismo grupo comparten UNA query
// por carga de página. Se invalida en los cambios de sesión (useAuth).
const cacheRoster: Partial<Record<GrupoRoster, Promise<ItemRoster[]>>> = {}

export function invalidarCacheRoster(): void {
  delete cacheRoster.cajero
  delete cacheRoster.auxiliar
  delete cacheRoster.eventual
}

/**
 * Sincroniza el cache compartido con la lista vigente de un grupo. Lo llaman
 * los hooks del roster en cada cambio (alta/baja/edición/activar-desactivar),
 * de modo que cuando otra pantalla (p.ej. Nueva Semana) monta sus hooks y pide
 * el roster, reciba los datos FRESCOS y no un snapshot anterior a las ediciones.
 *
 * Sin esto, el cache quedaba fijado en la primera carga: como la app es una SPA
 * (no recarga al navegar), la generación de horarios leía el roster previo a los
 * cambios recién hechos en Colaboradores (desactivados que reaparecían, horarios
 * de AUX/eventuales sin actualizar). Se clona el array para no aliasear el estado
 * del hook dentro del cache compartido.
 */
export function actualizarCacheRoster(grupo: GrupoRoster, items: ItemRoster[]): void {
  if (!supabase && typeof localStorage !== 'undefined') {
    guardarAlmacen(claveConSucursal(CLAVES_ROSTER[grupo]), items)
  }
  cacheRoster[grupo] = Promise.resolve([...items])
}

/**
 * Lee el grupo de la cuenta y la sucursal activas. La carga nunca importa
 * el roster del dispositivo a la cuenta, incluso si el grupo está vacío.
 */
export async function cargarGrupoRoster<T extends ItemRoster>(grupo: GrupoRoster): Promise<T[]> {
  const enCache = cacheRoster[grupo]
  if (enCache) return enCache as Promise<T[]>

  const p = (async (): Promise<ItemRoster[]> => {
    if (!supabase) return leerAlmacen<T[]>(claveConSucursal(CLAVES_ROSTER[grupo]), [])
    const uid = await backendUid()
    if (!uid) return []

    const { data, error } = await supabase
      .from('colaboradores')
      .select('*')
      .eq('grupo', grupo)
      .eq('sucursal_id', getSucursalActual())
      .order('created_at', { ascending: true })
    if (error) throw new Error(`Error cargando roster (${grupo}) de Supabase: ${error.message}`)
    return (data as FilaRoster[]).map(f => filaAItemRoster(grupo, f))
  })()

  cacheRoster[grupo] = p
  void p.catch(() => {
    if (cacheRoster[grupo] === p) delete cacheRoster[grupo]
  })
  return p as Promise<T[]>
}

const escriturasRoster = new Map<string, Promise<void>>()

/** Serializa los cambios sucesivos de la misma ficha y reintenta el último. */
export async function guardarItemRoster(grupo: GrupoRoster, item: ItemRoster): Promise<void> {
  if (!supabase) return
  const fila = itemAFilaRoster(grupo, item)
  const pendiente = escriturasRoster.get(item.id)
  const escritura = (async () => {
    const uid = await backendUid()
    if (!uid || !supabase) return
    await pendiente?.catch(() => {})
    const { error } = await supabase.from('colaboradores').upsert({ ...fila, local_id: uid })
    if (!error) {
      const indice = colaSync.findIndex(op => op.clave === `roster:${item.id}`)
      if (indice >= 0) colaSync.splice(indice, 1)
      emitirEstadoSync()
      return
    }
    console.warn('Error guardando roster; reintentando sync con Supabase:', error.message)
    encolarReintento(`roster:${item.id}`, async () => {
      if (!supabase || escriturasRoster.has(item.id)) return false
      const cliente = supabase
      const reintento = (async () => {
        if (await backendUid() !== uid) return false
        const { error: fallo } = await cliente.from('colaboradores').upsert({ ...fila, local_id: uid })
        return !fallo
      })()
      const barrera = reintento.then(() => {}, () => {})
      escriturasRoster.set(item.id, barrera)
      try {
        return await reintento
      } finally {
        if (escriturasRoster.get(item.id) === barrera) escriturasRoster.delete(item.id)
      }
    })
  })()
  escriturasRoster.set(item.id, escritura)
  try {
    await escritura
  } finally {
    if (escriturasRoster.get(item.id) === escritura) escriturasRoster.delete(item.id)
  }
}

export async function eliminarItemRoster(id: string): Promise<void> {
  const uid = await backendUid()
  if (!uid || !supabase) return
  await escriturasRoster.get(id)?.catch(() => {})
  const pendiente = colaSync.findIndex(op => op.clave === `roster:${id}`)
  if (pendiente >= 0) colaSync.splice(pendiente, 1)
  emitirEstadoSync()
  const { error } = await supabase.from('colaboradores').delete().eq('id', id)
  if (error) {
    console.warn('Baja de roster local; reintentando sync con Supabase:', error.message)
    encolarReintento(`roster-del:${id}`, async () => {
      if (!supabase) return false
      const { error: err } = await supabase.from('colaboradores').delete().eq('id', id)
      return !err
    })
  }
}
