import { useEffect, useRef } from 'react'
import { AUTHORS, CITATION, FUNDING, INSTITUTIONS, LICENSE, LINKS, PROJECT } from './credits'
import Blurb from './Blurb'
import BrandMark from './BrandMark'

// Flechita de enlace externo, la misma en todo el panel.
const Ext = () => <span className="ext" aria-hidden="true">↗</span>

// Panel "About": lo que alguien que llega del paper necesita sin salir de la herramienta — qué es,
// quién la firma, con qué datos corre y bajo qué licencia. Los bloques vacíos en credits.js
// (FUNDING, LINKS.repo/paper, LICENSE.url) no se renderizan.
// `focus`: id de sección a la que hacer scroll al abrir (p.ej. desde el enlace "How to cite" del
// nav, que quiere abrir el panel ya puesto en Citation en vez de que la persona la busque a mano).
export default function About({ man, onClose, focus }) {
  const dim = man?.spaces?.[man?.default_encoder]
  const cross = man?.cross_modal?.[man?.default_encoder]
  const citationRef = useRef(null)

  useEffect(() => {
    if (focus === 'citation') citationRef.current?.scrollIntoView({ block: 'start' })
  }, [focus])

  return (
    <div className="about-overlay" onClick={onClose}>
      <div className="about" onClick={(e) => e.stopPropagation()}>
        <button className="panel-close" onClick={onClose} aria-label="Close">
          <svg width="15" height="15" viewBox="0 0 14 14" aria-hidden="true">
            <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.6"
                  strokeLinecap="round" fill="none" />
          </svg>
        </button>

        <header className="about-head">
          <BrandMark />
          <div>
            <h2>{PROJECT.title}</h2>
            <p className="about-tagline">{PROJECT.tagline}</p>
          </div>
        </header>
        <Blurb className="about-blurb" man={man} />

        {AUTHORS.length > 0 && (
          <section className="group">
            <div className="group-title">Authors</div>
            <ul className="about-authors">
              {AUTHORS.map((a) => (
                <li key={a.name}>
                  {a.url
                    ? <a href={a.url} target="_blank" rel="noreferrer" className="author-link">{a.name}<Ext /></a>
                    : a.name}
                </li>
              ))}
            </ul>
          </section>
        )}

        {INSTITUTIONS.length > 0 && (
          <section className="group">
            <div className="group-title">Institutions</div>
            <ul className="about-orgs">
              {INSTITUTIONS.map((it) => (
                <li key={it.id}>
                  {it.logo && <img className="org-logo" src={it.logo} alt="" />}
                  {it.url ? <a href={it.url} target="_blank" rel="noreferrer">{it.name}<Ext /></a> : it.name}
                </li>
              ))}
            </ul>
          </section>
        )}

        {FUNDING && (
          <section className="group">
            <div className="group-title">Funding</div>
            <p className="hint">{FUNDING}</p>
          </section>
        )}

        <section className="group">
          <div className="group-title">Data &amp; model</div>
          <div className="about-stats">
            <div className="stat"><div className="v">{man?.n_objects?.toLocaleString('en') ?? '—'}</div><div className="k">Galaxies</div></div>
            <div className="stat"><div className="v">{man?.n_prism?.toLocaleString('en') ?? '—'}</div><div className="k">With PRISM spectrum</div></div>
            <div className="stat"><div className="v">{man?.encoders?.map((e) => e.toUpperCase()).join(' · ') ?? '—'}</div><div className="k">Models</div></div>
            <div className="stat"><div className="v">{dim ?? '—'}</div><div className="k">Image dimension</div></div>
            <div className="stat"><div className="v">{cross?.dim ?? '—'}</div><div className="k">Shared space (M2)</div></div>
            <div className="stat"><div className="v">{man?.version ?? '—'}</div><div className="k">Release</div></div>
          </div>
          <p className="hint">
            Imaging and spectra come from the JWST mosaics reduced by the{' '}
            <a href={LINKS.dja} target="_blank" rel="noreferrer">DAWN JWST Archive</a> (grizli).
            The catalog covers the fields of those mosaics, not the whole sky.
          </p>
        </section>

        <section className="group" ref={citationRef}>
          <div className="group-title">Citation</div>
          {CITATION.bibtex
            ? <pre className="bibtex">{CITATION.bibtex}</pre>
            : <p className="hint">{CITATION.note}</p>}
        </section>

        <section className="group">
          <div className="group-title">Links</div>
          <nav className="about-links">
            {LINKS.repo && <a href={LINKS.repo} target="_blank" rel="noreferrer">Source on GitHub<Ext /></a>}
            {LINKS.dja && <a href={LINKS.dja} target="_blank" rel="noreferrer">DAWN JWST Archive (data)<Ext /></a>}
            {LINKS.paper && <a href={LINKS.paper} target="_blank" rel="noreferrer">Paper<Ext /></a>}
            {LICENSE.name && (LICENSE.url
              ? <a href={LICENSE.url} target="_blank" rel="noreferrer">{LICENSE.name} license</a>
              : <span>{LICENSE.name} license</span>)}
          </nav>
        </section>
      </div>
    </div>
  )
}
