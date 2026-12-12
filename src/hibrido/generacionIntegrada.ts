import {asignarIdentidadesV2,convertirOutputDeV2} from '../algoritmo/adapter'
import type {InputAlgoritmo} from '../algoritmo/types'
import type {EntradaMultiArranque} from '../utils/generacionMultiArranque'
import type {ResultadoAsignacion} from '../types'
import {generarPropuestaHibrida,type EventoProgreso} from './orquestador'
import {explicarSinPropuesta} from '../utils/diagnosticoGeneracion'
import {semillasDeSemana} from '../utils/continuidad'
import {transporteHttpPiloto} from './transporteHttpPiloto'
import {politicaLaboratorioV1} from './politica'

/** 'ah2-hibrido-091-v1': semanas generadas antes de AH2-077 (solo 091). 'ah2-hibrido-v1': cualquier sucursal. */
export type AlgoritmoHibrido='ah2-hibrido-091-v1'|'ah2-hibrido-v1'
export interface RegistroHibrido {
 version:1; algoritmo:AlgoritmoHibrido; origen:'A'|'B'; estadoB:string; hashEntrada:string|null
 /** Snapshot acotado a la semana, sin JWT ni usuario Auth. Revalida ediciones y reexportación. */
 entrada:InputAlgoritmo; uiPorMotor:Record<string,string>
 minimosCajeros?:EntradaMultiArranque['contexto']['minimosCajeros']
 /** Auditoría del motor B en esta generación (null si B no respondió). */
 busquedaB?:BusquedaB|null
}
/** Resumen de la búsqueda de CP-SAT: tamaño del problema y, en total, ramas exploradas, descartes y brecha final. */
export interface BusquedaB {espacioLog10:number;variables:number;restricciones:number;segundos:number;ramas:number;descartes:number
 fases:{objetivo:string;estado:string;segundos:number|null;ramas:number|null;descartes:number|null;valor:number|null;cota:number|null}[]}
export function resumirBusquedaB(est:import('./contrato').EstadisticasModeloB|null|undefined,fases:import('./contrato').FaseB[]):BusquedaB|null{
 if(!est)return null
 const n=(x:number|null|undefined)=>typeof x==='number'&&Number.isFinite(x)?x:0
 return {espacioLog10:est.espacio_log10,variables:est.variables,restricciones:est.restricciones,
  segundos:Math.round(fases.reduce((t,f)=>t+n(f.segundos),0)*10)/10,ramas:fases.reduce((t,f)=>t+n(f.ramas),0),descartes:fases.reduce((t,f)=>t+n(f.descartes),0),
  fases:fases.map(f=>({objetivo:f.objetivo,estado:f.estado,segundos:f.segundos??null,ramas:f.ramas??null,descartes:f.descartes??null,valor:f.valor??null,cota:f.cota??null}))}
}
export interface EntradaIntegrada {entrada:EntradaMultiArranque;servicio:string;token:string}
export async function generarSemanaIntegrada(e:EntradaIntegrada,onProgreso?:(p:EventoProgreso)=>void,signal?:AbortSignal):Promise<ResultadoAsignacion> {
 const sucursal=e.entrada.input.sucursal_id
 if(!sucursal)throw new Error('Falta la sucursal de la generación.')
 if(Object.keys(e.entrada.input.disponibilidad_eventual).length&&!e.entrada.input.disponibilidad_caja_eventual)throw new Error('Falta la disponibilidad de caja de los EVENTUALES. Cargala en Configuración → Configuración del motor («Disponibilidad de caja de un EVENTUAL»), o generá con el motor anterior.')
 if(signal?.aborted)throw new DOMException('Generación cancelada','AbortError')
 const input=politicaLaboratorioV1({...e.entrada.input,equilibrio_semanal_version:2})
 // AH2-063: continuidad dentro del mes (semillas en ids del motor; las mismas identidades que usa la conversión).
 const continuidad=e.entrada.continuidad?{semillas:semillasDeSemana(e.entrada.continuidad.semanaAnterior,asignarIdentidadesV2([...e.entrada.cajeros,...e.entrada.auxiliares,...e.entrada.eventuales]).v2PorUi),margenHoras:e.entrada.continuidad.margenHoras}:undefined
 const salida=await generarPropuestaHibrida(input,{id:crypto.randomUUID(),sucursal,timeoutMs:150000,continuidad,
  parametros:{segundos:120,modo:'global',semilla:20261119},transporte:transporteHttpPiloto(e.servicio,async()=>e.token,signal),onProgreso})
 if(signal?.aborted)throw new DOMException('Generación cancelada','AbortError')
 // AH2-062: sin propuesta válida se explica por qué, con nombres y sin códigos.
 if(!salida.propuesta||!salida.origen){
  const ids=asignarIdentidadesV2([...e.entrada.cajeros,...e.entrada.auxiliares,...e.entrada.eventuales])
  throw new Error(explicarSinPropuesta(salida.conflictos,Object.fromEntries([...ids.uiPorV2].map(([k,p])=>[k,p.nombre]))))
 }
 if(salida.bloqueos.length)throw new Error(`Faltan datos para generar con el motor híbrido: ${salida.bloqueos.join(', ')}.`)
 const {cajeros,auxiliares,eventuales}=e.entrada
 const resultado=convertirOutputDeV2(salida.propuesta,cajeros,auxiliares,eventuales)
 // La propuesta de CP-SAT no trae `cobertura_total_pct`: se usa la cobertura medida por el orquestador (validadores de A),
 // la misma para A y B. Sin esto el PDF mostraba «Cobertura al generar: 0.0 %».
 if(typeof salida.coberturaPomPct==='number')resultado.porcentajeCobertura=salida.coberturaPomPct
 const ids=asignarIdentidadesV2([...cajeros,...auxiliares,...eventuales])
 resultado.hibrido={version:1,algoritmo:'ah2-hibrido-v1',origen:salida.origen,estadoB:salida.estadoB,hashEntrada:salida.hashEntrada,
  entrada:input,minimosCajeros:structuredClone(e.entrada.contexto.minimosCajeros??[]),busquedaB:resumirBusquedaB(salida.estadisticasB,salida.fasesB),uiPorMotor:Object.fromEntries([...ids.uiPorV2].map(([k,p])=>[k,p.id]))}
 resultado.alertas.push(salida.origen==='B'?'Motor híbrido: se eligió una propuesta mejor validada.':salida.motivoSeleccion?.startsWith('Continuidad')?`Motor híbrido: ${salida.motivoSeleccion}`:`Motor híbrido: se conserva A como respaldo validado (${salida.estadoB}).`)
 return resultado
}
