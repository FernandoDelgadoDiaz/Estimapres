import type { BusquedaB } from '../../hibrido/generacionIntegrada'

const miles = (n: number) => n.toLocaleString('es-AR')

/** Auditoría del motor B (CP-SAT): tamaño del problema y cuánto exploró para llegar a su propuesta. */
export function DetalleBusqueda({ b, origen }: { b: BusquedaB; origen?: 'A' | 'B' }) {
  const primera = b.fases[0]
  const demostrado = primera?.estado === 'OPTIMAL'
  return (
    <details data-testid="detalle-busqueda" style={{ fontSize: '13px', color: 'var(--text-muted)', margin: '4px 0 12px' }}>
      <summary style={{ cursor: 'pointer' }}>Cómo se calculó (motor B)</summary>
      <ul style={{ margin: '8px 0 0', paddingLeft: '18px', lineHeight: 1.6 }}>
        <li>Combinaciones posibles antes de aplicar las reglas: <strong>≈ 10<sup>{Math.round(b.espacioLog10)}</sup></strong></li>
        <li>Exploró <strong>{miles(b.ramas)}</strong> caminos y descartó <strong>{miles(b.descartes)}</strong> por no cumplir reglas o no mejorar, en {String(b.segundos).replace('.', ',')} s.</li>
        <li>{demostrado ? 'Demostró que la cobertura es la mejor posible con estas reglas.' : 'Terminó por tiempo: es la mejor cobertura que encontró, sin demostrar que no exista otra mejor.'}</li>
        <li>Modelo: {miles(b.variables)} variables y {miles(b.restricciones)} restricciones.</li>
        {origen && <li>Horario elegido: {origen === 'B' ? 'el de este motor.' : 'el del motor A (el de este motor no lo mejoraba).'}</li>}
      </ul>
    </details>
  )
}
