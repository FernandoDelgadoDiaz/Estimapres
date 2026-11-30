import {describe,it,expect} from 'vitest'
import {resumirBusquedaB} from '../generacionIntegrada'

describe('Auditoría del motor B: resumen de la búsqueda',()=>{
 it('suma ramas, descartes y segundos de las fases y conserva el tamaño del problema',()=>{
  const r=resumirBusquedaB({espacio_log10:193.2,espacio_turnos_log10:92,espacio_apoyo_log10:101.2,variables:7197,restricciones:3123},
   [{objetivo:'faltantes',estado:'OPTIMAL',segundos:80.25,ramas:400000,descartes:100000,valor:66,cota:66},{objetivo:'cobertura_ponderada',estado:'FEASIBLE',segundos:39.7,ramas:73317,descartes:29985}])!
  expect(r).toMatchObject({espacioLog10:193.2,variables:7197,restricciones:3123,ramas:473317,descartes:129985,segundos:120})
  expect(r.fases[1]).toMatchObject({objetivo:'cobertura_ponderada',valor:null,cota:null})
 })
 it('sin estadísticas (B viejo o sin respuesta) no inventa nada',()=>{
  expect(resumirBusquedaB(null,[])).toBeNull()
  expect(resumirBusquedaB(undefined,[{objetivo:'faltantes',estado:'FEASIBLE'}])).toBeNull()
 })
})
