import { ArrowUpRight } from 'lucide-react';
import type { CSSProperties } from 'react';
import { aboutPage as copy } from '../content/about.ts';
import { projectLinks } from '../content/profile.ts';

const CURRENT_YEAR = Math.max(2026, new Date().getFullYear());
const START_YEAR = copy.timelineStartYear;
const TOTAL_YEARS = CURRENT_YEAR - START_YEAR;
const ACTIVE_ERA_START = copy.timeline.find((era) => era.active)?.startYear ?? 2021;
const MAJOR_YEARS = new Set([START_YEAR, 2014, ACTIVE_ERA_START, CURRENT_YEAR]);
const TIMELINE_YEARS = Array.from({ length: TOTAL_YEARS + 1 }, (_, i) => START_YEAR + i);

const ERA_COLUMNS = copy.timeline
  .map((era) => `${(era.endYear ?? CURRENT_YEAR) - era.startYear}fr`)
  .join(' ');

const ACTIVE_BEAM_START = `${((ACTIVE_ERA_START - START_YEAR) / TOTAL_YEARS) * 100}%`;

function tickTone(year: number) {
  if (year === CURRENT_YEAR) return 'end';
  if (year === ACTIVE_ERA_START) return 'active';
  if (MAJOR_YEARS.has(year)) return 'major';
  return 'minor';
}

export default function AboutPage() {
  return (
    <div className="about-page">
      <section className="about-hero-stage" aria-labelledby="about-name">
        <div className="about-light" aria-hidden="true" />
        <div className="about-hero-blend" aria-hidden="true" />

        <header className="about-header">
          <a className="about-wordmark" href="/">
            FELIX.PY
          </a>
          <nav className="about-nav" aria-label="Primary">
            <a href="/">Home</a>
            {projectLinks.map((project) => (
              <a key={project.href} href={project.href} target="_blank" rel="noopener noreferrer">
                {project.title}
              </a>
            ))}
            <a className="about-nav-active" href={copy.path} aria-current="page">
              About
            </a>
          </nav>
        </header>

        <main className="about-hero">
          <h1 id="about-name">{copy.heading}</h1>
          <p className="about-role">{copy.subtitle}</p>
          <p className="about-bio">{copy.bio}</p>
        </main>

        <section className="about-timeline" aria-label={copy.careerLabel}>
          <div className="about-scale" aria-hidden="true">
            <span className="about-scale-hairline" />
            <span className="about-scale-beam" style={{ left: ACTIVE_BEAM_START }} />
            {TIMELINE_YEARS.map((year) => {
              const offset = ((year - START_YEAR) / TOTAL_YEARS) * 100;
              return (
                <span
                  key={year}
                  className={`about-scale-tick about-scale-tick-${tickTone(year)}`}
                  style={{ left: `${offset}%` }}
                />
              );
            })}
          </div>

          <ol
            className="about-eras"
            style={{ '--about-era-columns': ERA_COLUMNS } as CSSProperties}
          >
            {copy.timeline.map((era) => (
              <li
                key={era.years}
                className={era.active ? 'about-era about-era-active' : 'about-era'}
              >
                <span className="about-vrail" aria-hidden="true">
                  <span className="about-vrail-line" />
                  <span className="about-vrail-major" />
                  <span className="about-vrail-minor about-vrail-minor-a" />
                  <span className="about-vrail-minor about-vrail-minor-b" />
                  {era.active && <span className="about-vrail-end" />}
                </span>
                <p className="about-era-years">{era.years}</p>
                <h2 className="about-era-name">{era.name}</h2>
                <p className="about-era-role">{era.role}</p>
              </li>
            ))}
          </ol>
        </section>
      </section>

      <section id="links" className="about-links-section" aria-labelledby="links-heading">
        <div className="about-links-rail">
          <p className="about-links-eyebrow">{copy.linksEyebrow}</p>
          <h2 id="links-heading" className="about-links-title">
            <span>{copy.linksTitleLine1}</span>
            <span className="about-links-title-muted">{copy.linksTitleLine2}</span>
          </h2>
          <p className="about-links-note">{copy.linksNote}</p>
        </div>

        <div className="about-links-stage">
          <div className="about-flagship-grid">
            {copy.flagshipLinks.map((link) => (
              <a
                key={link.num}
                className={`about-flagship about-flagship-${link.accent}`}
                href={link.href}
                target="_blank"
                rel="noopener noreferrer"
              >
                <div className="about-flagship-top">
                  <span className="about-flagship-num">{link.num}</span>
                  <ArrowUpRight className="about-flagship-arrow" aria-hidden="true" />
                </div>
                <div className="about-flagship-copy">
                  <h3>{link.title}</h3>
                  <p>{link.description}</p>
                </div>
                <span className="about-flagship-domain">{link.domain}</span>
              </a>
            ))}
          </div>

          <ul className="about-link-index">
            {copy.additionalLinks.map((link, index) => (
              <li key={link.href}>
                <a
                  className="about-link-row"
                  href={link.href}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <span className="about-link-row-left">
                    <span className="about-link-num">
                      {String(copy.flagshipLinks.length + index + 1).padStart(2, '0')}
                    </span>
                    <span className="about-link-name">{link.title}</span>
                    <span className="about-link-note">{link.note}</span>
                  </span>
                  <span className="about-link-row-right">
                    <span className="about-link-domain">{link.domain}</span>
                    <ArrowUpRight className="about-link-arrow" aria-hidden="true" />
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section id="studio" className="about-portal-section" aria-labelledby="studio-heading">
        <div className="about-horizon">
          <div className="about-horizon-bloom" aria-hidden="true" />
          <div className="about-horizon-hairline" aria-hidden="true" />
          <h2 id="studio-heading" className="about-horizon-title">
            <span className="about-horizon-prefix">{copy.studioPrefix}</span>
            <em className="about-horizon-name">{copy.studioName}</em>
          </h2>
          <p className="about-horizon-subtitle">{copy.studioDescription}</p>
          <a className="about-portal-cta" href="/">
            <span>{copy.explore}</span>
            <ArrowUpRight aria-hidden="true" />
          </a>
        </div>

        <footer className="about-footer">
          <div className="about-footer-brand">
            <a className="about-footer-wordmark" href="/">
              FELIX.PY
            </a>
            <p className="about-footer-motto">{copy.motto}</p>
          </div>
          <nav className="about-footer-links" aria-label="Social profiles">
            {copy.footerLinks.map((link) => (
              <a key={link.label} href={link.href} target="_blank" rel="noopener noreferrer">
                {link.label}
              </a>
            ))}
          </nav>
        </footer>
      </section>
    </div>
  );
}
