/**
 * Auditoría (propietario): de la necesidad cubierta, cuánto aporta cada grupo, en el orden de la cascada.
 * En cada media hora se reparte lo cubierto: primero cajeros (FULL/PART), después supervisores y por último
 * eventuales; las cajas de más no suman. La suma de los tres porcentajes es la cobertura total.
 */
import type { ResultadoAsignacion } from '../types'
import { HORAS_FRANJAS } from '../types'

export interface AporteGrupo { horas: number; pct: number }
export interface AportesCobertura { necesidadHoras: number; cajeros: AporteGrupo; supervisores: AporteGrupo; eventuales: AporteGrupo; totalPct: number }

const SLOTS = 30
const aMin = (h: string) => { const [a, b] = h.split(':').map(Number); return a * 60 + (b || 0) }

export function aportesCobertura(r: Pick<ResultadoAsignacion, 'horarios' | 'cajaAux' | 'cajaEventual'>, necesidadFranjas: number[][]): AportesCobertura | null {
  const dem = Array.from({ length: 7 }, () => Array<number>(SLOTS).fill(0))
  HORAS_FRANJAS.forEach((h, fi) => {
    const s = (aMin(h) - 8 * 60) / 30
    if (s >= 0 && s < SLOTS) for (let d = 0; d < 7; d++) dem[d][s] = necesidadFranjas[fi]?.[d] ?? 0
  })
  const cuenta = () => Array.from({ length: 7 }, () => Array<number>(SLOTS).fill(0))
  const caj = cuenta(), aux = cuenta(), ev = cuenta()
  for (const h of r.horarios) {
    if (h.rolGeneral !== 'cajero') continue
    for (const j of h.jornadas) {
      if (j.esFranco) continue
      for (const t of j.turnos) for (let m = aMin(t.inicio); m < aMin(t.fin); m += 30) {
        const s = Math.floor((m - 8 * 60) / 30)
        if (s >= 0 && s < SLOTS) caj[j.dia][s]++
      }
    }
  }
  const sumar = (dest: number[][], filas?: { slotsCajaPorDia: boolean[][] }[]) => {
    for (const a of filas ?? []) a.slotsCajaPorDia.forEach((f, d) => f.forEach((x, s) => { if (x && d < 7 && s < SLOTS) dest[d][s]++ }))
  }
  sumar(aux, r.cajaAux)
  sumar(ev, r.cajaEventual)
  let total = 0, c = 0, a = 0, e = 0
  for (let d = 0; d < 7; d++) for (let s = 0; s < SLOTS; s++) {
    const n = dem[d][s]
    if (n <= 0) continue
    total += n
    const pc = Math.min(n, caj[d][s]), pa = Math.min(n - pc, aux[d][s]), pe = Math.min(n - pc - pa, ev[d][s])
    c += pc; a += pa; e += pe
  }
  if (!total) return null
  const g = (x: number): AporteGrupo => ({ horas: x / 2, pct: Math.round((1000 * x) / total) / 10 })
  return { necesidadHoras: total / 2, cajeros: g(c), supervisores: g(a), eventuales: g(e), totalPct: Math.round((1000 * (c + a + e)) / total) / 10 }
}
