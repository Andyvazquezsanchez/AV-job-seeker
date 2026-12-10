// Search place, portal searches and keyword noise (version 1.3.4).
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const jf = require('../../lib/job-filter');
const portales = require('../../lib/portales');
const fit = require('../../lib/fit');

describe('LinkedIn search place', () => {
  it('uses the country id for the country, a place in it or the user country', () => {
    expect(jf.geoFor('Argentina', '')).toBe('100446943');
    expect(jf.geoFor('Buenos Aires, Argentina', '')).toBe('100446943');
    expect(jf.geoFor('CABA', 'Argentina')).toBe('100446943');
    expect(jf.buildSearchUrl({ keywords: 'HRBP', location: 'Córdoba', country: 'Argentina' })).toContain('geoId=100446943');
  });
  it('leaves other countries and unknown places to LinkedIn', () => {
    expect(jf.geoFor('Madrid, España', 'Argentina')).toBeNull();
    expect(jf.geoFor('Estados Unidos', 'Argentina')).toBeNull();
    expect(jf.geoFor('Buenos Aires', '')).toBeNull();
    expect(jf.buildSearchUrl({ keywords: 'HRBP', location: 'Madrid, España', country: 'Argentina' })).not.toContain('geoId');
  });
});

describe('portal searches', () => {
  const titles = ['recursos humanos', 'rrhh', 'rr hh', 'human resources', 'hr business partner', 'reclutador'];
  it('skips spelling variants and translations of a search already chosen', () => {
    const t = portales.searchTerms({}, titles);
    expect(t).toContain('recursos humanos');
    expect(t).toContain('rrhh');
    expect(t).not.toContain('rr hh');
    expect(t).not.toContain('human resources');
    expect(t.length).toBe(4);
  });
  it('puts Spanish titles first and treats gender variants as one search', () => {
    const t = portales.searchTerms({}, titles);
    expect(t.indexOf('reclutador')).toBeLessThan(t.indexOf('hr business partner'));
    expect(portales.searchTerms({}, ['reclutador', 'reclutadora', 'selección'])).toEqual(['reclutador', 'selección']);
  });
  it('uses the user own searches when there are', () => {
    expect(portales.searchTerms({ portal_queries: ['reclutador', 'selección', 'reclutador', ' '] }, titles)).toEqual(['reclutador', 'selección']);
  });
});

describe('job keywords', () => {
  const d = `Acerca del empleo
We're Hiring!
Join our team as a Recruiter.
Locations: Mendoza, Cordoba
Requirements:
- Más de 2 años de experiencia laboral
- Proficiency in English
- Experience with applicant tracking systems (CEIPAL)
- Strong time management`;
  it('leaves out page labels, slogans, places and years of experience', () => {
    const terms = fit.keywords(d, 'Reclutamiento IT').missing.map((t) => t.toLowerCase());
    for (const bad of ['acerca del empleo', "we're hiring", 'mendoza', 'cordoba', 'proficiency']) expect(terms).not.toContain(bad);
    expect(terms.some((t) => /a[nñ]os/.test(t))).toBe(false);
    expect(terms).toContain('ceipal');
    expect(terms).toContain('time management');
  });
  it('leaves out the company talking about itself or to the reader', () => {
    const pitch = `Why Join Us?
You will play a pivotal role in a fast-paced environment.
Responsibilities:
- Leveraging your expertise to drive process excellence
- Manage full cycle recruitment using CEIPAL
Requirements:
- Knowledge of Boolean search`;
    const terms = fit.keywords(pitch, 'Reclutamiento').missing.map((t) => t.toLowerCase());
    expect(terms.some((t) => /pivotal|fast|expertise|excellence|join/.test(t))).toBe(false);
    expect(terms).toContain('ceipal');
    expect(terms).toContain('boolean search');
  });
});
