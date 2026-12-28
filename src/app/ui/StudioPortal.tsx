import { useState } from 'react';
import { ArrowRight, ArrowUpRight, Compass, X } from 'lucide-react';
import { siFacebook, siGithub, siInstagram, siX, type SimpleIcon } from 'simple-icons';
import { projectLinks, publicProfiles } from '../../content/profile';
import { local, type Locale } from '../locale';
import {
  Button,
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from '../../ui';

const profileLinks: readonly { label: string; href: string; icon: SimpleIcon }[] = [
  { label: 'X', href: publicProfiles.x, icon: siX },
  { label: 'GitHub', href: publicProfiles.githubProfile, icon: siGithub },
  { label: 'Instagram', href: publicProfiles.instagram, icon: siInstagram },
  { label: 'Facebook', href: publicProfiles.facebook, icon: siFacebook },
];

function BrandIcon({ icon }: { icon: SimpleIcon }) {
  return (
    <svg
      className="studio-portal-brand-icon"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d={icon.path} />
    </svg>
  );
}

function PortalLinks({ locale }: { locale: Locale }) {
  const t = (en: string, zh: string) => local(locale, en, zh);
  return (
    <nav className="studio-portal-nav" aria-label={t('Site navigation', '站点导航')}>
      <a className="studio-portal-row" href="/about">
        <span className="studio-portal-row-title">{t('About', '关于')}</span>
        <span className="studio-portal-row-meta">
          {t('Bio & career', '个人简介与经历')}
          <ArrowRight className="studio-portal-arrow" aria-hidden="true" size={16} />
        </span>
      </a>
      {projectLinks.map((project) => (
        <a
          key={project.href}
          className="studio-portal-row"
          href={project.href}
          target="_blank"
          rel="noopener noreferrer"
        >
          <span className="studio-portal-row-title">{project.title}</span>
          <span className="studio-portal-row-meta">
            {project.summary[locale]}
            <ArrowUpRight className="studio-portal-arrow" aria-hidden="true" size={16} />
          </span>
        </a>
      ))}

      <div className="studio-portal-socials">
        {profileLinks.map((link) => (
          <a
            key={link.label}
            className="studio-portal-chip"
            href={link.href}
            target="_blank"
            rel="noopener noreferrer"
          >
            <span className="studio-portal-chip-label">
              <BrandIcon icon={link.icon} />
              <span>{link.label}</span>
            </span>
            <ArrowUpRight className="studio-portal-chip-arrow" aria-hidden="true" size={13} />
          </a>
        ))}
      </div>
    </nav>
  );
}

export default function StudioPortal({
  locale,
  mobile = false,
}: {
  locale: Locale;
  mobile?: boolean;
}) {
  const t = (en: string, zh: string) => local(locale, en, zh);
  const [sheetOpen, setSheetOpen] = useState(false);

  const triggerInner = (
    <>
      <span className="studio-portal-beacon" aria-hidden="true" />
      <span className="studio-portal-brand">FELIX.PY</span>
      <Compass className="studio-portal-icon" aria-hidden="true" size={14} strokeWidth={2} />
    </>
  );

  if (mobile) {
    return (
      <>
        <Button
          className="studio-portal-trigger"
          data-studio-portal-trigger=""
          data-open={sheetOpen ? '' : undefined}
          aria-haspopup="dialog"
          aria-expanded={sheetOpen}
          aria-label={t('Open Felix Yang links panel', '打开个人空间面板')}
          onClick={() => setSheetOpen(true)}
        >
          {triggerInner}
        </Button>
        <Dialog
          open={sheetOpen}
          modal
          presentation="dialog"
          onOpenChange={(nextOpen) => setSheetOpen(nextOpen)}
        >
          <DialogBackdrop className="studio-portal-backdrop" data-studio-portal-backdrop="" />
          <DialogContent
            className="studio-portal-panel studio-portal-sheet"
            data-studio-portal=""
            initialFocus="content"
            keepMounted
          >
            <div className="studio-portal-hairline" aria-hidden="true" />
            <div className="studio-portal-handle" aria-hidden="true" />
            <div className="studio-portal-head">
              <div className="studio-portal-identity">
                <DialogTitle className="studio-portal-title">Felix Yang</DialogTitle>
                <DialogDescription className="studio-portal-subtitle">
                  {t('Full-stack engineer building with AI', '用 AI 做产品的全栈工程师')}
                </DialogDescription>
              </div>
              <DialogClose
                className="studio-portal-close"
                aria-label={t('Close panel', '关闭面板')}
              >
                <X aria-hidden="true" size={16} strokeWidth={2.2} />
              </DialogClose>
            </div>
            <PortalLinks locale={locale} />
          </DialogContent>
        </Dialog>
      </>
    );
  }

  return (
    <Popover presentation="popover">
      <PopoverTrigger
        className="studio-portal-trigger"
        data-studio-portal-trigger=""
        aria-label={t('Open Felix Yang links panel', '打开个人空间面板')}
      >
        {triggerInner}
      </PopoverTrigger>
      <PopoverContent
        className="studio-portal-panel studio-portal-popover"
        data-studio-portal=""
        side="top"
        align="start"
        sideOffset={14}
        collisionPadding={16}
        keepMounted
      >
        <div className="studio-portal-hairline" aria-hidden="true" />
        <div className="studio-portal-head">
          <div className="studio-portal-identity">
            <PopoverTitle className="studio-portal-title">Felix Yang</PopoverTitle>
            <PopoverDescription className="studio-portal-subtitle">
              {t('Full-stack engineer building with AI', '用 AI 做产品的全栈工程师')}
            </PopoverDescription>
          </div>
          <PopoverClose className="studio-portal-close" aria-label={t('Close panel', '关闭面板')}>
            <X aria-hidden="true" size={15} strokeWidth={2.2} />
          </PopoverClose>
        </div>
        <PortalLinks locale={locale} />
      </PopoverContent>
    </Popover>
  );
}
