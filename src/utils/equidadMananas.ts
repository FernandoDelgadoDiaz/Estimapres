/**
 * AH2-076 · Mañanas: criterio de equidad, no regla fija (decisión del propietario, 10/12/2026; todas las sucursales).
 *
 * - Solo FULL. Los PART (con o sin horas adicionales) no tienen mínimo de mañanas.
 * - La cobertura va primero: ningún FULL tiene mañanas obligatorias en la semana, SALVO quien ya lleva 2 semanas
 *   seguidas sin ninguna mañana (según las semanas guardadas): esa persona tiene al menos 1 esta semana.
 * - El reparto parejo de mañanas en el mes lo siguen haciendo la rotación y la equidad de los motores (después de la
 *   cobertura).
 * Se expresa con la regla `mananas_min` que los dos motores y el validador ya entienden (si hay varias, rige la menor).
 */
import type { ExcepcionSemanal, SemanaHistorial } from '../types'

export const SEMANAS_MAXIMAS_SIN_MANANA = 2

function lunesAnterior(lunes: string, semanas: number): string {
  const d = new Date(`${lunes}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() - 7 * semanas)
  return d.toISOString().slice(0, 10)
}

/** Última versión guardada de la semana que empieza en `lunes`. */
function versionDe(historial: SemanaHistorial[], lunes: string): SemanaHistorial | undefined {
  return historial.filter(h => h.fechaLunes === lunes).sort((a, b) => (b.version ?? 1) - (a.version ?? 1) || b.generadoEl.localeCompare(a.generadoEl))[0]
}

export function mananasPorEquidad(
  cajeros: Array<{ nombre: string; tipo: string }>,
  historial: SemanaHistorial[],
  lunes: string,
): ExcepcionSemanal[] {
  const previas = Array.from({ length: SEMANAS_MAXIMAS_SIN_MANANA }, (_, k) => versionDe(historial, lunesAnterior(lunes, k + 1)))
  return cajeros.filter(c => c.tipo === 'FULL' || c.tipo === 'PART').map(c => {
    // FULL: 1 si en TODAS las semanas anteriores consideradas (guardadas) trabajó y no tuvo ninguna mañana.
    const sinManana = c.tipo === 'FULL' && previas.every(s => {
      const r = s?.resumenPorColaborador[c.nombre]
      return !!r && r.francos < 7 && r.mananas === 0
    })
    return {
      id: `equidad_mananas_${c.nombre}`, colaboradorNombre: c.nombre, tipo: 'mananas_min' as const, valor: sinManana ? '1' : '0',
      descripcion: sinManana ? `equidad de mañanas: ${SEMANAS_MAXIMAS_SIN_MANANA} semanas seguidas sin mañana` : 'mañanas según la cobertura',
    }
  })
}
