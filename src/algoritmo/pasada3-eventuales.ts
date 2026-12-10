// src/algoritmo/pasada3-eventuales.ts
// Pasada 3: activacion de eventuales para cubrir SOLO el deficit residual real de la Pasada 2
// (ya descontada la cobertura de AUX), dentro de su disponibilidad y fuera de la apertura.
// Referencia: ai/architecture.md §7.1 Pasada 3.
// Prompt 3.a.

import { reservadoSector, topeEventual } from "./politicaRecursos";
import type {
  InputAlgoritmo,
  AsignacionEv,
  DiaSemana,
  SlotIdx,
  ResultadoSemanal,
} from "./types";
import { esMaxBloquesCajaEventual, slotLimiteCajaEventual } from "./reglasCajaEventual";
import type { ResultadoPasada2 } from "./pasada2-auxiliares";

export interface ResultadoPasada3 {
  asignacion_eventual: Record<string, AsignacionEv[][]>; // [colab_id][dia][slot]
  deficit_3: number[][]; // 7 x 30, deficit residual final
  horas_caja_por_eventual: Record<string, number>;
}

const DIAS: DiaSemana[] = [0, 1, 2, 3, 4, 5, 6];
const SLOTS_POR_DIA = 30;
const SLOTS_APERTURA_EV = 2; // primer slot que puede cubrir un eventual (09:00)

export function ejecutarPasada3(
  input: InputAlgoritmo,
  resultado_pasada2: ResultadoPasada2
): ResultadoPasada3 {
  // === PASO 1: Clonar disponibilidad_eventual como asignacion inicial ===
  // Preserva NO_DISPONIBLE / NO_USADO tal como vienen del input.
  const asignacion_eventual: Record<string, AsignacionEv[][]> = {};
  for (const [evId, matriz] of Object.entries(input.disponibilidad_eventual)) {
    asignacion_eventual[evId] = matriz.map(fila => fila.map(x => x === "CAJA" ? "NO_USADO" : x) as AsignacionEv[]);
  }

  // === PASO 2: Inicializar contador horas-caja por eventual ===
  const horas_caja_por_eventual: Record<string, number> = {};
  for (const evId of Object.keys(asignacion_eventual)) {
    horas_caja_por_eventual[evId] = 0;
  }

  // === PASO 3: Clonar deficit_2 como deficit actual ===
  const deficit_actual: number[][] = resultado_pasada2.deficit_2.map(fila => [...fila]);

  // AH2-074: ningún eventual supera en la semana las horas de caja del AUX (con caja) que menos tiene.
  const cajaAux = Object.values(resultado_pasada2.asignacion_aux)
    .map(m => m.reduce((n, fila) => n + fila.filter(x => x === "CAJA").length, 0)).filter(n => n > 0);
  const topeAux = input.eventual_no_supera_aux && cajaAux.length ? Math.min(...cajaAux) : Infinity;

  // === PASO 4: Para cada dia, cubrir slots con deficit usando eventuales ===
  const limite = slotLimiteCajaEventual(input.eventuales_caja_hora_limite) ?? SLOTS_POR_DIA;
  const maxBloques = input.max_bloques_caja_eventual_dia;
  for (const dia of DIAS) {
    const bloques = new Map<string, number>();
    const slots_con_deficit: Array<{ slot: SlotIdx; deficit: number }> = [];
    // #38: la apertura 08:00–09:00 (slots 0 y 1) nunca la cubren eventuales:
    // con «apertura solo AUX» la abre exactamente un AUX; sin ella, un cajero
    // FULL/PART. El faltante queda informado, no se tapa con un eventual.
    for (let slot = SLOTS_APERTURA_EV; slot < limite; slot++) {
      if (deficit_actual[dia][slot] > 0) {
        slots_con_deficit.push({ slot, deficit: deficit_actual[dia][slot] });
      }
    }
    // Priorizar slots con mayor deficit, ponderado por los criterios de
    // cobertura aprendidos del supervisor (pesos_franja).
    const peso = (s: SlotIdx) => (input.pesos_franja?.[s] ?? 1) * (input.peso_cobertura?.[dia]?.[s] ?? 1);
    slots_con_deficit.sort((a, b) => b.deficit * peso(b.slot) - a.deficit * peso(a.slot));

    for (const { slot } of slots_con_deficit) {
      // Eventuales disponibles = aquellos con NO_USADO en este slot
      const disponibles: string[] = [];
      for (const [evId, matriz] of Object.entries(asignacion_eventual)) {
        const fila = matriz[dia];
        if (fila[slot] !== "NO_USADO" || reservadoSector(input,evId,dia,slot) || horas_caja_por_eventual[evId]*2 >= Math.min(topeEventual(input,evId), topeAux)) continue;
        const cambioBloques = 1 - Number(fila[slot - 1] === "CAJA") - Number(fila[slot + 1] === "CAJA");
        if (!esMaxBloquesCajaEventual(maxBloques) || (bloques.get(evId) ?? 0) + cambioBloques <= maxBloques) {
          disponibles.push(evId);
        }
      }

      if (disponibles.length === 0) continue;

      const n_activar = Math.min(deficit_actual[dia][slot], disponibles.length);

      // Equidad: menor horas acumuladas primero, desempate alfabetico
      disponibles.sort((a, b) => {
        const hA = horas_caja_por_eventual[a];
        const hB = horas_caja_por_eventual[b];
        if (hA !== hB) return hA - hB;
        return a.localeCompare(b);
      });

      for (let i = 0; i < n_activar; i++) {
        const evElegido = disponibles[i];
        const fila = asignacion_eventual[evElegido][dia];
        const cambioBloques = 1 - Number(fila[slot - 1] === "CAJA") - Number(fila[slot + 1] === "CAJA");
        bloques.set(evElegido, (bloques.get(evElegido) ?? 0) + cambioBloques);
        fila[slot] = "CAJA";
        horas_caja_por_eventual[evElegido] += 0.5;
        deficit_actual[dia][slot] = Math.max(0, deficit_actual[dia][slot] - 1);
      }
    }
  }

  return { asignacion_eventual, deficit_3: deficit_actual, horas_caja_por_eventual };
}

// ============== COMPATIBILIDAD CON ORQUESTADOR (placeholder) ==============
// Wrapper legacy para el orquestador.ts placeholder. Sera eliminado cuando
// el orquestador se reescriba en Prompt 4+.

export function asignarEventuales(
  _input: InputAlgoritmo,
  _jornadas_full_legacy: unknown,
  _jornadas_part_legacy: unknown,
  _asignacion_aux_legacy: unknown
): Pick<ResultadoSemanal, "asignacion_eventual"> {
  return { asignacion_eventual: {} };
}
