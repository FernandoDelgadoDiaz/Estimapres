import {cargarDatosPiloto} from './pilotoDatos'
import {canonico} from './contrato'
/** Integración en Nueva semana. La ruta anterior queda intacta y se elige antes de acceder al servicio. */
import {supabase} from '../lib/supabase'
import {pedirSesionPiloto} from './transporteHttpPiloto'
import {getSucursalActual,SUCURSAL_POR_DEFECTO} from '../utils/sucursal'
import type {OpcionesGeneracion} from '../algoritmo/adapter'
import type {EdicionTopes} from './topesContrato'
import {editarTopes} from './topesContrato'
import {cargarConfiguracionMotor,resolverConfiguracion,type FilaConfigMotor,type TrazaConfig} from './configuracionPersistente'

export interface ConfigDespliegueHibrido {habilitado:boolean;servicio:string}
/**
 * AH2-051 (decisión del propietario, 21/11/2026): hasta acá la sucursal operó en simulación; el aprendizaje
 * (rotación y correcciones) arranca de cero desde su paso a producción real. Lo anterior queda archivado.
 */
export const INICIO_APRENDIZAJE: Record<string, string> = { '091': '2026-11-21T20:39:00Z' }
/** Semanas que alimentan el aprendizaje: generadas desde el inicio de producción de la sucursal. */
export const desdeInicioAprendizaje = <T extends { generadoEl: string }>(semanas: T[], sucursal: string) => {
 const inicio = INICIO_APRENDIZAJE[sucursal]
 return inicio ? semanas.filter(s => s.generadoEl >= inicio) : semanas
}
/**
 * Semanas que alimentan el aprendizaje al generar la semana `lunes`: desde el inicio de producción (AH2-051)
 * y solo ANTERIORES a esa semana (AH2-052: una versión previa de la misma semana no es «la semana anterior»).
 */
export const semanasParaAprender = <T extends { generadoEl: string; fechaLunes: string }>(semanas: T[], sucursal: string, lunes: string) =>
 desdeInicioAprendizaje(semanas, sucursal).filter(s => !lunes || s.fechaLunes < lunes)
export function configHibrido():ConfigDespliegueHibrido {
 return {habilitado:import.meta.env.VITE_AH2_HIBRIDO_091==='true',servicio:import.meta.env.VITE_AH2_OPTIMIZER_URL??''}
}
/** AH2-077: cualquier sucursal con código válido; el servicio decide qué cuentas y sucursales atiende. */
export const CODIGO_SUCURSAL=/^[A-Za-z0-9_-]{1,32}$/
export function usaHibrido(sucursal:string,anterior=false,cfg=configHibrido()) {
 return CODIGO_SUCURSAL.test(sucursal)&&!anterior&&cfg.habilitado&&/^https:\/\//.test(cfg.servicio)
}
/** AH2-077: el servicio no atiende esta cuenta o sucursal (401/403). La pantalla usa el motor anterior, como antes. */
export class HibridoNoHabilitado extends Error {}
/**
 * AH2-077: el flujo híbrido aplica a cualquier sucursal. Sin Supabase (modo local o pruebas) no hay sesión que
 * verificar, y solo la sucursal por defecto conserva el flujo híbrido de siempre; las demás usan el motor anterior.
 */
export function hibridoEnPantalla(sucursal:string,rechazado:boolean,conSupabase=!!supabase,cfg=configHibrido()){
 return usaHibrido(sucursal,false,cfg)&&!rechazado&&(conSupabase||sucursal===SUCURSAL_POR_DEFECTO)
}
export type FuenteConfig='persistida'|'servicio'
/**
 * Configuración privada del motor para la sucursal. Precedencia (AH2-042):
 * 1. Si la sucursal tiene ALGUNA fila en `configuracion_motor_sucursal` (activa o no: ya se importó o configuró), la
 *    configuración guardada es la ÚNICA fuente, para siempre: se resuelve para la semana (permanentes + excepciones).
 *    Desactivar reglas NUNCA devuelve la sucursal a Secret Manager; sin reglas vigentes, el motor recibe solo lo vigente.
 * 2. Solo si la sucursal nunca guardó configuración (o la tabla todavía no existe), se usa la del servicio (transición).
 * El servicio se consulta siempre: verifica identidad, sucursal y origen y despierta CP-SAT.
 */
export async function configuracionAutenticada(sucursal:string,signal?:AbortSignal,cfg=configHibrido(),semana?:string) {
 if(!usaHibrido(sucursal,false,cfg)||!supabase)throw new Error('El motor híbrido no está habilitado para esta sucursal.')
 const {data:{user},error}=await supabase.auth.getUser()
 if(error||!user||user.is_anonymous)throw new Error('Iniciá sesión nuevamente para usar el motor híbrido.')
 const token=async()=>{
  const {data:{session}}=await supabase!.auth.getSession()
  if(!session||session.user.id!==user.id||session.user.is_anonymous)throw new Error('La sesión cambió. Volvé a generar.')
  return session.access_token
 }
 const sesion=await pedirSesionPiloto(cfg.servicio,token,signal,sucursal).catch((e:unknown)=>{
  const status=(e as {status?:number})?.status
  throw status===401||status===403?new HibridoNoHabilitado(e instanceof Error?e.message:'Sin acceso al motor híbrido.'):e
 })
 if(sesion.usuario!==user.id||sesion.sucursal!==sucursal||getSucursalActual()!==sucursal)throw new Error('El servicio no corresponde a esta cuenta y sucursal.')
 // Solo las opciones privadas aprobadas. No se permite que el servidor reemplace reglas/contratos de pantalla.
 const opciones:OpcionesGeneracion={}
 for(const k of ['disponibilidad_caja_eventual','topes_caja_eventual_contrato','condiciones_supervisor','excepcion_apertura_aux_unico'] as const) {
  if(sesion.configuracion[k]!==undefined)Object.assign(opciones,{[k]:sesion.configuracion[k]})
 }
 const persistida=await cargarConfiguracionMotor(supabase,user.id,sucursal)
 const filas:FilaConfigMotor[]=persistida.filas.filter(f=>f.activa)
 let fuente:FuenteConfig='servicio',traza:TrazaConfig[]=[],efectivas=opciones
 if(persistida.filas.length){
  fuente='persistida'
  if(semana){
   const r=resolverConfiguracion(filas,sucursal,semana)
   // Un conflicto bloquea solo la generación híbrida de esa semana, con su detalle; no se envía una configuración parcial.
   if(r.conflictos.length)throw new Error(`La configuración del motor tiene conflictos para la semana del ${semana}: ${r.conflictos.map(c=>c.detalle).join(' ')} Corregilos en Reglas → Configuración del motor o usá el motor anterior.`)
   efectivas=r.opciones;traza=r.traza
  }
  else efectivas={}
 }
 return {opciones:efectivas,opcionesServicio:opciones,fuente,traza,filas:persistida.filas,tablaDisponible:persistida.disponible,token:await token(),servicio:cfg.servicio,usuario:user.id}
}
export function opcionesIntegradas(base:OpcionesGeneracion,privadas:OpcionesGeneracion,sucursal:string,semana:string,topes?:EdicionTopes):OpcionesGeneracion {
 return {...base,...privadas,politica_recursos_version:1,sucursal_id:sucursal,semana,
  topes_caja_eventual_contrato:topes?editarTopes(privadas.topes_caja_eventual_contrato,sucursal,semana,topes,'edición del supervisor en Aliada Horarios'):privadas.topes_caja_eventual_contrato}
}

export type DotacionBase=Awaited<ReturnType<typeof cargarDatosPiloto>>
/** Impide enviar una copia local/obsoleta. Las excepciones semanales siguen resolviéndose en la pantalla. */
export async function verificarDatosActuales(usuario:string,sucursal:string,base:DotacionBase) {
 const actual=await cargarDatosPiloto(usuario,sucursal)
 const ordenar=(rows:{id:string}[])=>[...rows].sort((a,b)=>a.id.localeCompare(b.id))
 for(const k of ['cajeros','auxiliares','eventuales','reglas'] as const)if(canonico(ordenar(actual[k]))!==canonico(ordenar(base[k])))throw new Error('La dotación o las reglas cambiaron. Recargá Nueva semana antes de generar; no se envió la copia anterior al optimizador.')
}
