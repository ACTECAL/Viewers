import React, { ReactNode, useState, useEffect } from 'react';
import classNames from 'classnames';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  Icons,
  Button,
  ToolButton,
} from '../';
import { IconPresentationProvider } from '@ohif/ui-next';

import NavBar from '../NavBar';

// Todo: we should move this component to composition and remove props base

interface HeaderProps {
  children?: ReactNode;
  menuOptions: Array<{
    title: string;
    icon?: string;
    onClick: () => void;
  }>;
  isReturnEnabled?: boolean;
  onClickReturnButton?: () => void;
  // A tooltip for the back arrow (Spectra Desktop: "Back to the library").
  returnTitle?: string;
  isSticky?: boolean;
  WhiteLabeling?: {
    createLogoComponentFn?: (React: any, props: any) => ReactNode;
  };
  PatientInfo?: ReactNode;
  Secondary?: ReactNode;
  UndoRedo?: ReactNode;
}

function Header({
  children,
  menuOptions,
  isReturnEnabled = true,
  onClickReturnButton,
  returnTitle,
  isSticky = false,
  WhiteLabeling,
  PatientInfo,
  UndoRedo,
  Secondary,
  ...props
}: HeaderProps): ReactNode {
  const onClickReturn = () => {
    if (isReturnEnabled && onClickReturnButton) {
      onClickReturnButton();
    }
  };

  const [theme, setTheme] = useState(() => localStorage.getItem('theme') || 'dark');

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('theme', theme);
  }, [theme]);

  const toggleTheme = () => {
    setTheme(prev => (prev === 'dark' ? 'light' : 'dark'));
  };

  // The signed-in person's name (or a share-link guest's). The actecal-erp extension stores it in
  // sessionStorage 'actecal_userName' and announces it with the 'actecal:user' event; without it
  // (standalone edition, or before it loads) nothing is shown.
  const [userName, setUserName] = useState(() => {
    try {
      return sessionStorage.getItem('actecal_userName') || '';
    } catch {
      return '';
    }
  });

  useEffect(() => {
    const onUser = (event: Event) => setUserName((event as CustomEvent).detail?.name || '');
    window.addEventListener('actecal:user', onUser);
    return () => window.removeEventListener('actecal:user', onUser);
  }, []);

  return (
    <IconPresentationProvider
      size="large"
      IconContainer={ToolButton}
    >
        <NavBar
          isSticky={isSticky}
          className="mobile-desktop-header"
          {...props}
        >
        <div className="relative h-[48px] w-full">
          <div className="flex h-full w-full items-center">
            {/* LEFT 70%: Logo / Back / Secondary / Toolbar */}
            <div className="flex h-full min-w-0 items-center" style={{ width: '70%', flexBasis: '70%' }}>
              {/* MOBILE ONLY: SVG Logo */}
              <div className="md:hidden relative z-50 pointer-events-auto ml-2 flex flex-shrink-0 items-center">
                <div className="w-8 h-8 opacity-80 cursor-pointer">
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" className="w-full h-full">
                    <rect x="15" y="40" width="10" height="20" rx="5" fill="#5ACCE6" opacity="0.6" />
                    <rect x="35" y="25" width="10" height="50" rx="5" fill="#0D6EFD" opacity="0.8" />
                    <rect x="55" y="10" width="10" height="80" rx="5" fill="#FFFFFF" />
                    <rect x="75" y="30" width="10" height="40" rx="5" fill="#5ACCE6" />
                  </svg>
                </div>
                <div className="flex flex-col justify-center ml-1">
                  <span className="text-[13px] font-bold text-white leading-none tracking-widest mt-1">SPECTRA</span>
                </div>
              </div>

              {/* DESKTOP ONLY: Original Logo & Back Button */}
              <div
                className={classNames(
                  'mr-3 hidden md:inline-flex flex-shrink-0 items-center',
                  isReturnEnabled && 'cursor-pointer'
                )}
                onClick={onClickReturn}
                title={isReturnEnabled ? returnTitle : undefined}
                data-cy="return-to-work-list"
              >
                {isReturnEnabled && <Icons.ArrowLeft className="text-primary ml-1 h-7 w-7" />}
                <div className="ml-1">
                  {WhiteLabeling?.createLogoComponentFn?.(React, props) || <Icons.OHIFLogo />}
                </div>
              </div>

              <div className="hidden md:block flex-shrink-0">{Secondary}</div>

              {/* CENTER: Primary Toolbar */}
              <div className="flex min-w-0 flex-1 items-center justify-center">
                <div className="flex items-center justify-center space-x-1 md:space-x-2">{children}</div>
              </div>
            </div>

            {/* RIGHT 30%: UndoRedo / PatientInfo / theme / settings */}
            <div className="flex h-full min-w-0 select-none items-center justify-end" style={{ width: '30%', flexBasis: '30%' }}>
              <div className="hidden md:flex flex-shrink-0 items-center">
                {UndoRedo}
              </div>
              <div className="border-muted mx-1.5 h-[25px] border-r hidden md:block"></div>

              {/* Constrain Patient Name to 40% width on mobile */}
              <div className="w-[40vw] overflow-hidden md:w-auto md:max-w-none flex-shrink-0">
                {PatientInfo}
              </div>

              <div className="border-muted mx-1.5 h-[25px] border-r hidden md:block"></div>

              {/* Signed-in user (hidden in the public offline edition, which has no sign-in) */}
              {!isReturnEnabled && window.config?.actecal?.edition !== 'offline' && userName && (
                <div
                  className="hidden md:flex flex-shrink-0 items-center text-white mr-4 text-sm font-semibold"
                  title={userName}
                  data-cy="header-user-name"
                >
                  <span className="max-w-[220px] truncate">{userName}</span>
                </div>
              )}

              <div className="flex-shrink-0 hidden md:flex items-center mr-2">
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={toggleTheme}
                  className="text-primary hover:bg-muted mt-2 h-full w-full"
                  title="Toggle Theme"
                >
                  {theme === 'dark' ? (
                    <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinelinejoin="round" className="text-yellow-400">
                      <circle cx="12" cy="12" r="5"></circle>
                      <line x1="12" y1="1" x2="12" y2="3"></line>
                      <line x1="12" y1="21" x2="12" y2="23"></line>
                      <line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line>
                      <line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line>
                      <line x1="1" y1="12" x2="3" y2="12"></line>
                      <line x1="21" y1="12" x2="23" y2="12"></line>
                      <line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line>
                      <line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line>
                    </svg>
                  ) : (
                    <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinelinejoin="round" className="text-gray-800">
                      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>
                    </svg>
                  )}
                </Button>
              </div>

              <div className="flex-shrink-0 hidden md:block">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="text-primary hover:bg-muted mt-2 h-full w-full"
                    >
                      <Icons.ByName name="settings" className="w-5 h-5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {menuOptions.map((option, index) => {
                      const IconComponent = option.icon
                        ? Icons[option.icon as keyof typeof Icons]
                        : null;
                      return (
                        <DropdownMenuItem
                          key={index}
                          onSelect={option.onClick}
                          className="flex items-center gap-2 py-2"
                        >
                          {IconComponent && (
                            <span className="flex h-4 w-4 items-center justify-center">
                              <Icons.ByName name={option.icon} />
                            </span>
                          )}
                          <span className="flex-1">{option.title}</span>
                        </DropdownMenuItem>
                      );
                    })}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          </div>
        </div>
      </NavBar>
    </IconPresentationProvider>
  );
}

export default Header;
