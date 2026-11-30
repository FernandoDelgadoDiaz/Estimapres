import type { BusquedaB } from '../../hibrido/generacionIntegrada'
import type { AportesCobertura } from '../../utils/aportesCobertura'

const miles = (n: number) => n.toLocaleString('es-AR')

/** Auditoría del motor B (CP-SAT): tamaño del problema y cuánto exploró para llegar a su propuesta. */
export function DetalleBusqueda({ b, origen, aportes }: { b?: BusquedaB | null; origen?: 'A' | 'B'; aportes?: AportesCobertura | null }) {
  const primera = b?.fases[0]
  const pct = (x: number) => `${x.toFixed(1).replace('.', ',')} %`
  const hs = (x: number) => `${String(x).replace('.', ',')} h`
  const demostrado = primera?.estado === 'OPTIMAL'
  return (
    <details data-testid="detalle-busqueda" style={{ fontSize: '11px', color: 'var(--text-muted)', opacity: 0.7, margin: '4px 0 12px' }}>
      <summary style={{ cursor: 'pointer' }}>Auditoría</summary>
      <ul style={{ margin: '8px 0 0', paddingLeft: '18px', lineHeight: 1.6 }}>
        {aportes && <li data-testid="aportes-cobertura">Cobertura {pct(aportes.totalPct)} = cajeros <strong>{pct(aportes.cajeros.pct)}</strong> ({hs(aportes.cajeros.horas)})
          {' + '}supervisores <strong>{pct(aportes.supervisores.pct)}</strong> ({hs(aportes.supervisores.horas)})
          {' + '}eventuales <strong>{pct(aportes.eventuales.pct)}</strong> ({hs(aportes.eventuales.horas)}) de {hs(aportes.necesidadHoras)} necesarias.</li>}
        {b && <>
        <li>Combinaciones posibles antes de aplicar las reglas: <strong>≈ 10<sup>{Math.round(b.espacioLog10)}</sup></strong></li>
        <li>Exploró <strong>{miles(b.ramas)}</strong> caminos y descartó <strong>{miles(b.descartes)}</strong> por no cumplir reglas o no mejorar, en {String(b.segundos).replace('.', ',')} s.</li>
        <li>{demostrado ? 'Demostró que la cobertura es la mejor posible con estas reglas.' : 'Terminó por tiempo: es la mejor cobertura que encontró, sin demostrar que no exista otra mejor.'}</li>
        <li>Modelo: {miles(b.variables)} variables y {miles(b.restricciones)} restricciones.</li>
        </>}
        {origen && <li>Horario elegido: {origen === 'B' ? 'el de este motor.' : 'el del motor A (el de este motor no lo mejoraba).'}</li>}
      </ul>
    </details>
  )
}
