import type {EntradaCondiciones} from './condicionesTipos'
import type { PoliticaRecursos } from './politicaRecursos'
// src/algoritmo/adapter.ts
// Capa de conversión entre los tipos de la UI (algoritmo viejo) y el algoritmo v2.
// Responsabilidad: traducir ida y vuelta sin que la UI necesite conocer el formato v2.

import type {
  Franja,
  Colaborador as ColaboradorUI,
  Auxiliar,
  Eventual,
  ExcepcionSemanal,
  ResultadoAsignacion,
  HorarioColaborador,
  JornadaAsignada,
  AsignacionCajaColaborador,
} from '../types';
import { HORAS_FRANJAS } from '../types';
import { PERFIL_HORAS_VIGENTE, resolverContratoHoras, aSlots, avisosCumplimiento, type PerfilHorasContrato } from './contratos';

import type {
  InputAlgoritmo,
  ResultadoSemanal,
  AsignacionAux,
  AsignacionEv,
  Jornada as JornadaV2,
  Colaborador as ColaboradorV2,
  MatrizPresencia,
  MatrizDisponibilidad,
  SesgoTurno,
} from './types';

// ==================== HELPERS ====================

/** Convierte slot index a "H:MM" (slot 0 = "8:00", slot 1 = "8:30", slot 16 = "16:00") */
function slotAHora(slot: number): string {
  return `${8 + Math.floor(slot / 2)}:${slot % 2 === 0 ? '00' : '30'}`;
}

/** Convierte nombre a id determinístico: "Full A" → "full_a" */
export function normalizarId(nombre: string): string {
  return nombre
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, '_');
}

// ==================== IDENTIDAD (ID-01, #9) ====================

/** Persona que entra al motor, con su id estable de UI/Supabase. */
interface PersonaUI { id: string; nombre: string }

export interface IdentidadesV2 {
  /** id de UI → id interno del motor */
  v2PorUi: Map<string, string>
  /** id interno del motor → persona de UI */
  uiPorV2: Map<string, PersonaUI>
  /** nombre normalizado → ids internos (más de uno = homónimos) */
  v2PorNombre: Map<string, string[]>
  /** grupos de nombres que colisionan al normalizar (p. ej. «José Pérez» / «Jose Perez») */
  homonimos: string[][]
}

/**
 * Asigna ids internos del motor sin colisiones.
 * - El id interno es efímero (no se persiste); lo persistido es siempre el id de UI.
 * - Si el nombre normalizado es único se conserva `normalizarId(nombre)`: así no cambia
 *   el orden de desempate de las pasadas 2/3 ni el resultado para rosters normales.
 * - Si dos personas normalizan igual, cada una recibe `nombre__<idUI>`: ya no se mezclan.
 * - Un mismo id de UI repetido es un error de datos (no se adivina quién es quién).
 */
export function asignarIdentidadesV2(personas: PersonaUI[]): IdentidadesV2 {
  const vistos = new Set<string>()
  for (const p of personas) {
    if (!p.id) throw new Error(`Colaborador sin id: «${p.nombre}».`)
    if (vistos.has(p.id)) throw new Error(`Id de colaborador duplicado: ${p.id}.`)
    vistos.add(p.id)
  }
  const porNombre = new Map<string, PersonaUI[]>()
  for (const p of personas) {
    const k = normalizarId(p.nombre)
    porNombre.set(k, [...(porNombre.get(k) ?? []), p])
  }
  const v2PorUi = new Map<string, string>()
  const uiPorV2 = new Map<string, PersonaUI>()
  const v2PorNombre = new Map<string, string[]>()
  const homonimos: string[][] = []
  for (const [k, grupo] of porNombre) {
    if (grupo.length > 1) homonimos.push(grupo.map(p => p.nombre))
    const ids = grupo.map(p => (grupo.length === 1 ? k : `${k}__${p.id}`))
    grupo.forEach((p, i) => { v2PorUi.set(p.id, ids[i]); uiPorV2.set(ids[i], p) })
    v2PorNombre.set(k, ids)
  }
  return { v2PorUi, uiPorV2, v2PorNombre, homonimos }
}

/** Personas que el adapter envía al motor (mismo criterio que convertirInputAV2). */
function personasDelMotor(cajeros: ColaboradorUI[], auxiliares: Auxiliar[], eventuales: Eventual[]): PersonaUI[] {
  return [
    ...cajeros.filter(c => c.tipo === 'FULL' || c.tipo === 'PART'),
    ...auxiliares.filter(a => a.activo),
    ...eventuales.filter(e => e.activo),
  ]
}

/** Convierte "HH:MM" a slot index (0 = 08:00). */
function horaStrASlot(hora: string): number {
  const [h, m] = hora.split(':').map(Number);
  return (h - 8) * 2 + (m >= 30 ? 1 : 0);
}

/**
 * Parsea un string de horario como "08:00-16:00" o "08:00-13:00|19:00-23:00"
 * en pares [slot_inicio, slot_fin).
 */
function parsearRangos(horarioStr: string): Array<[number, number]> {
  if (!horarioStr || horarioStr.trim() === '') return [];
  return horarioStr.split('|').map(rango => {
    const partes = rango.trim().split('-');
    return [horaStrASlot(partes[0]), horaStrASlot(partes[1])] as [number, number];
  });
}

export function construirMatrizAux(horarioSemanal: string[]): MatrizPresencia {
  const matriz: MatrizPresencia = Array.from({ length: 7 }, () =>
    Array(30).fill('NO_PRESENTE' as AsignacionAux)
  );
  for (let dia = 0; dia < 7; dia++) {
    for (const [inicio, fin] of parsearRangos(horarioSemanal[dia] ?? '')) {
      for (let s = Math.max(0, inicio); s < Math.min(30, fin); s++) {
        matriz[dia][s] = 'PARADO';
      }
    }
  }
  return matriz;
}

function construirMatrizEventual(horarioSemanal: string[]): MatrizDisponibilidad {
  const matriz: MatrizDisponibilidad = Array.from({ length: 7 }, () =>
    Array(30).fill('NO_DISPONIBLE' as AsignacionEv)
  );
  for (let dia = 0; dia < 7; dia++) {
    for (const [inicio, fin] of parsearRangos(horarioSemanal[dia] ?? '')) {
      for (let s = Math.max(0, inicio); s < Math.min(30, fin); s++) {
        matriz[dia][s] = 'NO_USADO';
      }
    }
  }
  return matriz;
}

// ==================== INPUT: UI → V2 ====================

/**
 * Convierte los datos de entrada de la UI al formato InputAlgoritmo del v2.
 * - cajeros: solo FULL y PART se incluyen en colaboradores v2 (los AUX se ignoran
 *   porque su info de horario viene de auxiliares[]).
 * - auxiliares: aportan presencia_aux y rol AUX.
 * - eventuales: aportan disponibilidad_eventual y rol EVENTUAL.
 */
/**
 * Opciones de generación provenientes de las capacidades configurables:
 * preferencias blandas (rotación + aprendizaje, keyed por NOMBRE), mínimos de
 * cajeros por franja (reglas del local) y tope de francos por día.
 */
export interface OpcionesGeneracion extends PoliticaRecursos, EntradaCondiciones {
  maxBloquesCajaEventualDia?: number
  /** AH2-070: tramos de caja por día de cada supervisor. */
  maxBloquesCajaAuxDia?: number
  /** AH2-074: ningún eventual con más caja semanal que el supervisor que menos tiene. */
  eventualNoSuperaAux?: boolean
  /** AH2-071: horas adicionales PART vigentes, por nombre. */
  horasAdicionales?: Record<string, { modo: 'exacto' | 'hasta'; horas: number }>
  /** AH2-070: nombres de cajeros que no deberían repetir franco el domingo. */
  domingoFrancoEvitar?: string[]
  eventualesCajaHoraLimite?: string
  /** AH2-053: último horario de salida de cajeros (FULL/PART), «HH:MM». Por defecto 22:30. */
  cajerosFinHoraLimite?: string
  /** AH2-075: días de la semana (0..6) con el local cerrado. */
  diasCerrados?: number[]
  /** AH2-076: peso de la cobertura por día y franja (7×30). */
  pesoCobertura?: number[][]
  /** AH2-075: días con cierre anticipado y la salida del personal. */
  cierresAnticipados?: Array<{ dia: number; salida: string }>
  preferenciasPorNombre?: Record<string, Partial<SesgoTurno>>;
  demandaMinima?: Array<{ dia: number; slotDesde: number; slotHasta: number; cantidad: number }>;
  maxFrancosDia?: number;
  /** AH2-066: tope de francos de cajeros por día (lunes a domingo). */
  maxFrancosPorDia?: number[];
  // Criterios de cobertura aprendidos: peso por slot (30 valores, default 1).
  pesosFranja?: number[];
  // Reglas operativas configurables de la sucursal (toggles con default).
  aperturaSoloAux?: boolean;
  sinAuxCierre?: boolean;
  supervisorJornadaCompleta?: boolean;
  francoMedioCorridos?: boolean;
  // #7: perfil de horas por contrato (máximo PART/FULL). Default: perfil vigente (PART ≤ 32 h).
  perfilHoras?: PerfilHorasContrato;
  // #7: objetivo operativo de cobertura de la sucursal (091: 95 %), solo para informar.
  coberturaObjetivoPct?: number;
}

/** AH2-053: salida máxima de cajeros si la sucursal no configura otra. */
export const FIN_CAJEROS_POR_DEFECTO = '22:30'

export function convertirInputAV2(
  necesidad: Franja[],
  cajeros: ColaboradorUI[],
  auxiliares: Auxiliar[],
  eventuales: Eventual[],
  excepciones: ExcepcionSemanal[],
  opciones?: OpcionesGeneracion
): InputAlgoritmo {
  // AH2-053: los cajeros terminan como máximo a esta hora (por defecto 22:30). Se expresa como la
  // excepción «no después de», que ambos motores y el validador ya aplican; un local puede fijar otra.
  // Sin valor (bancos de prueba y llamadas de bajo nivel) no se limita; la generación de la app siempre lo envía.
  const finCajeros = opciones?.cajerosFinHoraLimite
  const excepcionesFinCajeros: ExcepcionSemanal[] = finCajeros && finCajeros < '23:00'
    ? cajeros.filter(c => (c.tipo === 'FULL' || c.tipo === 'PART') && c.activo !== false)
        .map(c => ({ id: `fin-cajeros-${c.id}`, colaboradorNombre: c.nombre, tipo: 'no_despues_de', valor: finCajeros, descripcion: 'salida máxima de cajeros de la sucursal' }) as ExcepcionSemanal)
    : []
  // 1. Demanda 7×30
  const demanda: number[][] = Array.from({ length: 7 }, () => Array(30).fill(0));
  for (const franja of necesidad) {
    const [h, m] = franja.hora.split(':').map(Number);
    if (h < 8) continue; // franjas antes del inicio de operaciones
    const slot = (h - 8) * 2 + (m >= 30 ? 1 : 0);
    if (slot < 0 || slot >= 30) continue;
    for (let dia = 0; dia < 7; dia++) {
      demanda[dia][slot] = franja.necesidad[dia] ?? 0;
    }
  }

  // 1b. Reglas del local "mínimo N cajeros en franja": elevan la demanda
  // efectiva; el algoritmo prioriza cubrirlas con la capacidad disponible.
  for (const min of opciones?.demandaMinima ?? []) {
    const dias = min.dia >= 0 ? [min.dia] : [0, 1, 2, 3, 4, 5, 6];
    for (const dia of dias) {
      for (let s = Math.max(0, min.slotDesde); s < Math.min(30, min.slotHasta); s++) {
        demanda[dia][s] = Math.max(demanda[dia][s], min.cantidad);
      }
    }
  }

  // 2. Colaboradores v2: solo FULL y PART desde cajeros (ids sin colisiones, ID-01)
  const ident = asignarIdentidadesV2(personasDelMotor(cajeros, auxiliares, eventuales));
  const colaboradores: ColaboradorV2[] = [];
  // #7: contrato de horas por PART (objetivo = ficha; tope = min(ficha, máximo del perfil)).
  const contratos: NonNullable<InputAlgoritmo['contratos']> = {};
  const perfilHoras = opciones?.perfilHoras ?? PERFIL_HORAS_VIGENTE;
  for (const c of cajeros) {
    if (c.tipo === 'FULL' || c.tipo === 'PART') {
      const id = ident.v2PorUi.get(c.id)!;
      colaboradores.push({ id, nombre: c.nombre, rol: c.tipo, horasSemanales: c.horasSemanales });
      if (c.tipo === 'PART') {
        contratos[id] = aSlots(resolverContratoHoras('PART', c.horasSemanales, perfilHoras));
        // AH2-071: horas adicionales (exacto: esas horas; hasta: entre la ficha y esas horas).
        const ad = opciones?.horasAdicionales?.[c.nombre];
        const base = contratos[id].objetivoSlots;
        if (ad && base !== null && ad.horas * 2 >= base) {
          const max = Math.round(ad.horas * 2);
          contratos[id] = { ...contratos[id], objetivoSlots: ad.modo === 'exacto' ? max : base, maximoSlots: max,
            minimoSlots: ad.modo === 'exacto' ? max : base, adicional: { modo: ad.modo, maximoSlots: max } };
        }
      }
    }
  }

  // 3. AUX desde auxiliares (activos)
  const presencia_aux: Record<string, MatrizPresencia> = {};
  for (const aux of auxiliares) {
    if (!aux.activo) continue;
    const auxId = ident.v2PorUi.get(aux.id)!;
    colaboradores.push({ id: auxId, nombre: aux.nombre, rol: 'AUX' });
    presencia_aux[auxId] = construirMatrizAux(aux.horarioSemanal);
  }

  // 4. EVENTUAL desde eventuales (activos)
  const disponibilidad_eventual: Record<string, MatrizDisponibilidad> = {};
  for (const ev of eventuales) {
    if (!ev.activo) continue;
    const evId = ident.v2PorUi.get(ev.id)!;
    colaboradores.push({ id: evId, nombre: ev.nombre, rol: 'EVENTUAL' });
    disponibilidad_eventual[evId] = construirMatrizEventual(ev.horarioSemanal);
  }

  // 5. Preferencias blandas: nombre → id v2 (AH2-064: limitadas a ±12, el rango que aceptan A y B)
  let preferencias_turno: InputAlgoritmo['preferencias_turno'];
  if (opciones?.preferenciasPorNombre) {
    preferencias_turno = {};
    for (const [nombre, sesgo] of Object.entries(opciones.preferenciasPorNombre)) {
      // Preferencias aprendidas por nombre: con homónimos aplican a todos (se avisa en la salida).
      for (const id of ident.v2PorNombre.get(normalizarId(nombre)) ?? [normalizarId(nombre)]) {
        preferencias_turno[id] = limitarPreferencia(sesgo);
      }
    }
  }

  return {
    demanda,
    colaboradores,
    presencia_aux,
    disponibilidad_eventual,
    sucursal_id: opciones?.sucursal_id, semana: opciones?.semana,
    condiciones_supervisor: opciones?.condiciones_supervisor && {...opciones.condiciones_supervisor,condiciones:opciones.condiciones_supervisor.condiciones.map(c=>({...c,colaboradorId:c.colaboradorId?(ident.v2PorUi.get(c.colaboradorId)??c.colaboradorId):undefined}))},
    politica_recursos_version: opciones?.politica_recursos_version,
    supervision_apertura_externa: opciones?.supervision_apertura_externa,
    excepcion_apertura_aux_unico: opciones?.excepcion_apertura_aux_unico,
    max_caja_eventual_slots: topesCajaPorPersona(eventuales, opciones?.max_caja_eventual_slots, id => ident.v2PorUi.get(id) ?? id),
    reservas_sector_eventual: opciones?.reservas_sector_eventual && Object.fromEntries(Object.entries(opciones.reservas_sector_eventual).map(([id,m])=>[ident.v2PorUi.get(id) ?? id,m])),
    // Perfiles persistentes de disponibilidad de caja: IDs de UI → IDs del motor (mismo criterio que reservas).
    disponibilidad_caja_eventual: opciones?.disponibilidad_caja_eventual && {...opciones.disponibilidad_caja_eventual,perfiles:opciones.disponibilidad_caja_eventual.perfiles.map(p=>({...p,colaboradorId:ident.v2PorUi.get(p.colaboradorId) ?? p.colaboradorId}))},
    topes_caja_eventual_contrato: opciones?.topes_caja_eventual_contrato,
    max_bloques_caja_eventual_dia: opciones?.maxBloquesCajaEventualDia,
    max_bloques_caja_aux_dia: opciones?.maxBloquesCajaAuxDia,
    ...(opciones?.eventualNoSuperaAux ? { eventual_no_supera_aux: true } : {}),
    ...(opciones?.domingoFrancoEvitar?.length ? { domingo_franco_evitar: [...new Set(opciones.domingoFrancoEvitar
      .map(n => colaboradores.find(c => c.nombre === n && (c.rol === 'FULL' || c.rol === 'PART'))?.id).filter((x): x is string => !!x))] } : {}),
    eventuales_caja_hora_limite: opciones?.eventualesCajaHoraLimite,
    cajeros_fin_hora_limite: finCajeros,
    ...(opciones?.pesoCobertura ? { peso_cobertura: opciones.pesoCobertura.map(r => r.map(n => Math.max(1, Math.round(n)))) } : {}),
    ...(opciones?.diasCerrados?.length ? { dias_cerrados: [...new Set(opciones.diasCerrados)].sort((a, b) => a - b) } : {}),
    ...(opciones?.cierresAnticipados?.length ? { cierres_anticipados: opciones.cierresAnticipados.map(c => ({ dia: c.dia, salida: c.salida })) } : {}),
    excepciones: [...excepciones, ...excepcionesFinCajeros],
    preferencias_turno,
    max_francos_dia: opciones?.maxFrancosDia,
    ...(opciones?.maxFrancosPorDia?.length === 7 ? { max_francos_por_dia: opciones.maxFrancosPorDia.map(n => Math.max(0, Math.round(n))) } : {}),
    pesos_franja: opciones?.pesosFranja,
    apertura_solo_aux: opciones?.aperturaSoloAux,
    sin_aux_cierre: opciones?.sinAuxCierre,
    supervisor_jornada_completa: opciones?.supervisorJornadaCompleta,
    franco_medio_corridos: opciones?.francoMedioCorridos,
    contratos,
    cobertura_objetivo_pct: opciones?.coberturaObjetivoPct,
  };
}

// ==================== OUTPUT: V2 → UI ====================

/**
 * Convierte el ResultadoSemanal del v2 al ResultadoAsignacion que espera la UI.
 * Incluye el horario nominal de FULL, PART, AUX y eventuales.
 */
export function convertirOutputDeV2(
  resultado: ResultadoSemanal,
  cajeros: ColaboradorUI[],
  auxiliares: Auxiliar[],
  eventuales: Eventual[]
): ResultadoAsignacion {
  // Mapeo v2Id → UI id por identidad (no por nombre): homónimos no se mezclan (ID-01).
  const ident = asignarIdentidadesV2(personasDelMotor(cajeros, auxiliares, eventuales));
  const idMap: Record<string, string> = {};
  const nombreMap: Record<string, string> = {};
  for (const [v2Id, p] of ident.uiPorV2) { idMap[v2Id] = p.id; nombreMap[v2Id] = p.nombre; }

  // Construir HorarioColaborador[] con FULL y PART
  const horarios: HorarioColaborador[] = [];

  const entradas: Array<[Record<string, JornadaV2[]>, 'cajero']> = [
    [resultado.jornadas_full, 'cajero'],
    [resultado.jornadas_part, 'cajero'],
  ];

  for (const [jornadasMap, rolGeneral] of entradas) {
    for (const [v2Id, jornadas] of Object.entries(jornadasMap)) {
      const uiId = idMap[v2Id] ?? v2Id;
      const jornadasOrdenadas = [...jornadas].sort((a, b) => a.dia - b.dia);

      const jornadasAsignadas: JornadaAsignada[] = jornadasOrdenadas.map(j => {
        const esFranco = j.bloques.length === 0;
        const horas = j.bloques.reduce((sum, b) => sum + (b.slot_fin - b.slot_inicio) / 2, 0);
        const turnos = j.bloques.map(b => ({
          inicio: slotAHora(b.slot_inicio),
          fin: slotAHora(b.slot_fin),
        }));
        return {
          dia: j.dia,
          turnos,
          horas,
          esFranco,
          rol: esFranco ? 'franco' : 'cajero',
        };
      });

      horarios.push({
        colaboradorId: uiId,
        jornadas: jornadasAsignadas,
        totalHoras: jornadasAsignadas.reduce((s, j) => s + j.horas, 0),
        errores: [],
        rolGeneral,
      });
    }
  }

  // Filas AUX y EVENTUAL en horarios[]: permiten verlas y EDITARLAS en la UI
  // (Último horario / resultado) igual que a los cajeros.
  //  - AUX: su jornada es toda la presencia (PARADO y CAJA son trabajo).
  //  - EVENTUAL: su jornada son los bloques en CAJA (el resto trabaja en su sector).
  const jornadasDesdeMatriz = (
    matriz: string[][],
    esTrabajo: (estado: string) => boolean,
    rolTrabajo: JornadaAsignada['rol']
  ): JornadaAsignada[] =>
    Array.from({ length: 7 }, (_, dia) => {
      const turnos: { inicio: string; fin: string }[] = [];
      let inicio = -1;
      for (let s = 0; s <= 30; s++) {
        const activo = s < 30 && esTrabajo(matriz[dia][s]);
        if (activo && inicio === -1) inicio = s;
        else if (!activo && inicio !== -1) {
          turnos.push({ inicio: slotAHora(inicio), fin: slotAHora(s) });
          inicio = -1;
        }
      }
      const horas = turnos.reduce((sum, t) => {
        const [hi, mi] = t.inicio.split(':').map(Number);
        const [hf, mf] = t.fin.split(':').map(Number);
        return sum + (hf * 60 + mf - hi * 60 - mi) / 60;
      }, 0);
      const esFranco = turnos.length === 0;
      return { dia, turnos, horas, esFranco, rol: esFranco ? ('franco' as const) : rolTrabajo };
    });

  for (const aux of auxiliares.filter(a => a.activo)) {
    const v2Id = ident.v2PorUi.get(aux.id)!;
    // Con huecos H-A1/H-A2, no hay asignación en caja, pero la presencia nominal sigue vigente.
    const matriz = resultado.asignacion_aux[v2Id] ?? construirMatrizAux(aux.horarioSemanal);
    const jornadas = jornadasDesdeMatriz(matriz, e => e !== 'NO_PRESENTE', 'aux_supervisor');
    horarios.push({
      colaboradorId: aux.id,
      jornadas,
      totalHoras: jornadas.reduce((s, j) => s + j.horas, 0),
      errores: [],
      rolGeneral: 'aux_supervisor',
    });
  }
  for (const [v2Id, matriz] of Object.entries(resultado.asignacion_eventual)) {
    const jornadas = jornadasDesdeMatriz(matriz, e => e === 'CAJA', 'eventual_sector');
    horarios.push({
      colaboradorId: idMap[v2Id] ?? v2Id,
      jornadas,
      totalHoras: jornadas.reduce((s, j) => s + j.horas, 0),
      errores: [],
      rolGeneral: 'eventual_sector',
    });
  }

  // Cobertura real por slot [dia][slot]
  const coberturaSlot: number[][] = Array.from({ length: 7 }, () => Array(30).fill(0));

  for (const jornadas of [...Object.values(resultado.jornadas_full), ...Object.values(resultado.jornadas_part)]) {
    for (const j of jornadas) {
      for (const b of j.bloques) {
        for (let s = b.slot_inicio; s < b.slot_fin && s < 30; s++) {
          if (s >= 0) coberturaSlot[j.dia][s]++;
        }
      }
    }
  }
  for (const matriz of Object.values(resultado.asignacion_aux)) {
    for (let dia = 0; dia < 7; dia++) {
      for (let slot = 0; slot < 30; slot++) {
        if (matriz[dia][slot] === 'CAJA') coberturaSlot[dia][slot]++;
      }
    }
  }
  for (const matriz of Object.values(resultado.asignacion_eventual)) {
    for (let dia = 0; dia < 7; dia++) {
      for (let slot = 0; slot < 30; slot++) {
        if (matriz[dia][slot] === 'CAJA') coberturaSlot[dia][slot]++;
      }
    }
  }

  // Mapear HORAS_FRANJAS → coberturaFranjas y faltantesFranjas
  const numFranjas = HORAS_FRANJAS.length;
  const coberturaFranjas: number[][] = Array.from({ length: numFranjas }, () => Array(7).fill(0));
  const faltantesFranjas: number[][] = Array.from({ length: numFranjas }, () => Array(7).fill(0));

  for (let fi = 0; fi < numFranjas; fi++) {
    const hora = HORAS_FRANJAS[fi];
    const [h, m] = hora.split(':').map(Number);
    if (h < 8) continue; // 07:00 y 07:30 estan fuera de la grilla v2
    const slot = (h - 8) * 2 + (m >= 30 ? 1 : 0);
    if (slot < 0 || slot >= 30) continue;

    for (let dia = 0; dia < 7; dia++) {
      coberturaFranjas[fi][dia] = coberturaSlot[dia][slot];
      faltantesFranjas[fi][dia] = Math.max(0, resultado.metricas.deficit_por_slot[dia][slot]);
    }
  }

  // Horarios de CAJA de AUX y EVENTUAL (Pasadas 2 y 3) para el PDF (nombreMap: v2Id → nombre).

  const cajaAux: AsignacionCajaColaborador[] = Object.entries(resultado.asignacion_aux)
    .map(([v2Id, matriz]) => ({
      colaboradorId: idMap[v2Id] ?? v2Id,
      nombre: nombreMap[v2Id] ?? v2Id,
      slotsCajaPorDia: matriz.map(fila => fila.map(estado => estado === 'CAJA')),
    }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre));

  const cajaEventual: AsignacionCajaColaborador[] = Object.entries(resultado.asignacion_eventual)
    .map(([v2Id, matriz]) => ({
      colaboradorId: idMap[v2Id] ?? v2Id,
      nombre: nombreMap[v2Id] ?? v2Id,
      slotsCajaPorDia: matriz.map(fila => fila.map(estado => estado === 'CAJA')),
    }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre));

  // Alertas desde el reporte de reglas
  const alertas: string[] = [
    ...resultado.reporte_reglas.advertencias,
    ...(resultado.auditoria_condiciones?.aplicadas??[]).map(c=>`Condición ${c.id}: ${c.modo} ${c.tipo}${c.colaboradorId?' · '+(nombreMap[c.colaboradorId]??c.colaboradorId):''}${c.valor!==undefined?' = '+c.valor:''}${c.ventana?' (ingreso '+slotAHora(c.ventana.min)+'–'+slotAHora(c.ventana.max)+', salida hasta '+slotAHora(c.ventana.fin)+')':''}, ${c.desde} a ${c.hasta}; días ${c.dias.map(d=>d+1).join(',')}.`),
    ...(resultado.auditoria_condiciones?.excluidos.length?[`Gestión manual excluida del cálculo automático: ${resultado.auditoria_condiciones.excluidos.join(',')}. No se infiere franco ni ausencia.`]:[]),
    ...resultado.reporte_reglas.violaciones.map(v =>
      v.colab_id ? `${v.regla} (${nombreMap[v.colab_id] ?? v.colab_id}): ${v.detalle}` : `${v.regla}: ${v.detalle}`
    ),
    // ID-01: excepciones y preferencias se cargan por nombre; con homónimos aplican a todos.
    ...ident.homonimos.map(g =>
      `Nombres equivalentes: ${g.join(' / ')}. Se planifican por separado, pero las excepciones y preferencias cargadas por nombre aplican a todos. Diferenciá los nombres en Colaboradores.`
    ),
  ];

  const cumplimientoHoras = (resultado.cumplimiento_horas ?? []).map(c => ({ ...c, colab_id: idMap[c.colab_id] ?? c.colab_id, nombre: nombreMap[c.colab_id] ?? c.nombre }));
  // #7: objetivo de horas no alcanzado (con su motivo) y costo de la prioridad de horas.
  alertas.push(...avisosCumplimiento(cumplimientoHoras), ...avisosImpactoHoras(resultado.impacto_horas));

  return {
    horarios,
    coberturaFranjas,
    faltantesFranjas,
    alertas,
    porcentajeCobertura: resultado.metricas.cobertura_total_pct,
    cajaAux,
    cajaEventual,
    cumplimientoHoras,
    impactoHoras: resultado.impacto_horas,
    condicionesSupervisor: resultado.auditoria_condiciones && {...resultado.auditoria_condiciones,aplicadas:resultado.auditoria_condiciones.aplicadas.map(c=>({...c,colaboradorId:c.colaboradorId?(idMap[c.colaboradorId]??c.colaboradorId):undefined})),excluidos:resultado.auditoria_condiciones.excluidos.map(id=>idMap[id]??id)},
  };
}

const DIAS_CORTOS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
export const PREFIJO_IMPACTO_HORAS = 'Prioridad de horas PART:';

/**
 * #7 · AH2-020 (PROPUESTO): avisos sobre el costo de priorizar las horas objetivo.
 * Solo informan; la decisión de invertir la prioridad es del propietario/supervisor.
 */
export function avisosImpactoHoras(i?: import('./contratos').ImpactoPrioridadHoras): string[] {
  if (!i) return [];
  const f = (n: number) => `${n.toFixed(2).replace('.', ',')} %`;
  const out: string[] = [];
  if (i.franjasPeores.length || i.coberturaConPrioridadPct < i.coberturaSinPrioridadPct - 1e-9) {
    const lista = i.franjasPeores.slice(0, 8).map(x => `${DIAS_CORTOS[x.dia]} ${slotAHora(x.slot)}${x.pico ? ' (pico)' : ''}`).join(', ');
    out.push(`${PREFIJO_IMPACTO_HORAS} cumplir las horas objetivo deja la cobertura en ${f(i.coberturaConPrioridadPct)}; sin esa prioridad sería ${f(i.coberturaSinPrioridadPct)}${lista ? `. Franjas con más faltante: ${lista}${i.franjasPeores.length > 8 ? '…' : ''}` : ''}.`);
    if (i.franjasPeores.some(x => x.pico)) out.push(`${PREFIJO_IMPACTO_HORAS} la prioridad de horas afecta franjas pico de demanda. Revisar antes de aprobar.`);
  }
  if (i.coberturaConPrioridadPct < i.coberturaObjetivoPct && i.coberturaSinPrioridadPct >= i.coberturaObjetivoPct) {
    out.push(`${PREFIJO_IMPACTO_HORAS} la cobertura queda por debajo del objetivo de ${i.coberturaObjetivoPct} % solo por cumplir las horas objetivo. Decisión del supervisor.`);
  }
  if (i.sobrantesConPrioridadHoras > i.sobrantesSinPrioridadHoras) {
    out.push(`${PREFIJO_IMPACTO_HORAS} cumplir las horas objetivo agrega ${(i.sobrantesConPrioridadHoras - i.sobrantesSinPrioridadHoras).toString().replace('.', ',')} h de sobrante en caja.`);
  }
  return out;
}

/**
 * AH2-047: tope semanal de caja de cada EVENTUAL. El máximo de su ficha (Personal → «Máx. horas por semana»)
 * es su tope individual; el de Configuración por contrato es el techo. La compilación de disponibilidad
 * toma el menor de todos, así que acá solo se agrega el de la ficha (nunca lo amplía).
 */
export function topesCajaPorPersona(
  eventuales: Eventual[], previos: Record<string, number> | undefined, idMotor: (id: string) => string,
): Record<string, number> | undefined {
  const out: Record<string, number> = {}
  for (const [id, n] of Object.entries(previos ?? {})) out[idMotor(id)] = n
  for (const ev of eventuales) {
    const max = ev.maxHorasSemanales
    if (!ev.activo || typeof max !== 'number' || !Number.isFinite(max) || max < 0) continue
    const slots = Math.min(210, Math.floor(max * 2))
    const id = idMotor(ev.id)
    out[id] = id in out ? Math.min(out[id], slots) : slots
  }
  return Object.keys(out).length ? out : undefined
}

/**
 * AH2-064 · Las preferencias blandas se suman de varias fuentes (rotación mensual, domingos, aprendizaje) y pueden
 * pasar del rango que acepta el motor CP-SAT (−12…+12): si pasaban, B rechazaba TODA la entrada y la app usaba solo A
 * sin avisar. Se limitan cada valor al rango y se descartan claves que ningún motor entiende.
 */
const PREF_MAX = 12
const CLAVES_PREF = ['manana', 'tarde', 'cierre', 'franco'] as const
export function limitarPreferencia(s: Partial<SesgoTurno>): Partial<SesgoTurno> {
  const lim = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? Math.max(-PREF_MAX, Math.min(PREF_MAX, v)) : undefined
  const out: Partial<SesgoTurno> = {}
  for (const k of ['manana', 'tarde', 'cierre'] as const) { const v = lim(s[k]); if (v) out[k] = v }
  if (s.porDia) {
    const porDia: NonNullable<SesgoTurno['porDia']> = {}
    for (const [d, sd] of Object.entries(s.porDia)) {
      const x: Record<string, number> = {}
      for (const k of CLAVES_PREF) { const v = lim((sd as Record<string, unknown>)[k]); if (v) x[k] = v }
      if (Object.keys(x).length) porDia[Number(d)] = x
    }
    if (Object.keys(porDia).length) out.porDia = porDia
  }
  return out
}
