import { biography, publicProfiles } from './profile.ts';

export const siteOrigin = 'https://felixpy.com';
export const shareImage = '/media/graphics/felix-studio-preview.jpg';

export type AboutTimelineEra = {
  startYear: number;
  endYear: number | null;
  years: string;
  name: string;
  role: string;
  active?: boolean;
};

export type AboutFlagshipLink = {
  num: string;
  title: string;
  description: string;
  mobileDescription: string;
  domain: string;
  href: string;
  accent: 'ice' | 'amber';
};

export type AboutIndexLink = {
  num: string;
  title: string;
  note: string;
  domain: string;
  href: string;
};

export const aboutPage = {
  path: '/about',
  title: 'Felix Yang | Full-Stack Engineer Building with AI',
  description:
    'Felix Yang is a senior software engineer with over a decade of experience in the tech industry, exploring how AI fits into building apps, making videos, and designing games.',
  heading: 'Felix Yang',
  subtitle: 'Full-stack engineer building with AI',
  bio: 'I’m a senior software engineer with over a decade of experience in the tech industry. In my own projects, I explore how AI fits into building apps, making videos, and designing games.',
  careerLabel: 'Career timeline',
  timelineStartYear: 2010,
  timeline: [
    {
      startYear: 2010,
      endYear: 2014,
      years: biography.school.years.replace('–', ' — '),
      name: 'Beihang University',
      role: 'Computer Science',
    },
    {
      startYear: 2014,
      endYear: 2021,
      years: biography.first.years.replace('–', ' — '),
      name: 'Streaming video',
      role: 'Engineering Manager',
    },
    {
      startYear: 2021,
      endYear: null,
      years: '2021 — Now',
      name: 'Short-form video',
      role: 'Senior Software Engineer',
      active: true,
    },
  ] satisfies readonly AboutTimelineEra[],
  linksEyebrow: 'Elsewhere',
  linksTitleLine1: 'Selected',
  linksTitleLine2: 'links.',
  linksNote: 'Public profiles, open-source code, and places I share my work.',
  flagshipLinks: [
    {
      num: '01',
      title: 'X',
      description: 'Building in public — sharing apps, videos, and games made with AI.',
      mobileDescription: 'Building in public — apps, videos, and games with AI.',
      domain: 'x.com/gofelixpy',
      href: publicProfiles.x,
      accent: 'ice',
    },
    {
      num: '02',
      title: 'GitHub',
      description: 'Public repositories, AI projects, and WebGL experiments.',
      mobileDescription: 'Public repositories, AI projects, and experiments.',
      domain: 'github.com/felixpy',
      href: publicProfiles.githubProfile,
      accent: 'amber',
    },
  ] satisfies readonly AboutFlagshipLink[],
  additionalLinks: [
    {
      num: '03',
      title: 'Instagram',
      note: 'Photography & visual notes',
      domain: 'instagram.com/gofelixpy',
      href: publicProfiles.instagram,
    },
    {
      num: '04',
      title: 'Facebook',
      note: 'Personal updates & posts',
      domain: 'facebook.com/felixpy.1993',
      href: publicProfiles.facebook,
    },
    {
      num: '05',
      title: 'Vitrine',
      note: 'Interactive WebGPU 3D works & TSL shaders',
      domain: 'felixpy.com/vitrine',
      href: '/vitrine',
    },
    {
      num: '06',
      title: 'Felix Studio',
      note: 'Open-source 3D studio in React & Three.js',
      domain: 'github.com/felixpy/felixpy.com',
      href: publicProfiles.github,
    },
  ] satisfies readonly AboutIndexLink[],
  studioPrefix: 'Step inside',
  studioName: 'Felix Studio',
  studioDescription:
    'An interactive 3D studio built with React and Three.js — look around, change the skyline and weather, listen to music, and play Orbital Patrol.',
  explore: 'Explore studio',
  motto: 'Taste Is All You Need',
  footerLinks: [
    { label: 'GitHub', href: publicProfiles.githubProfile },
    { label: 'X', href: publicProfiles.x },
    { label: 'Instagram', href: publicProfiles.instagram },
    { label: 'Facebook', href: publicProfiles.facebook },
  ],
  imageAlt: 'The interactive 3D workspace in Felix Studio',
} as const;

export function formatWorkYears(years: number) {
  return `${years} ${years === 1 ? 'year' : 'years'}`;
}
