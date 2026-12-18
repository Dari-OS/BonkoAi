import * as React from 'react';
import { SignOut, UserCircle } from '@phosphor-icons/react';
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@/components/ui';
import { useBonkoStore } from '@/stores/bonkoStore';

export interface BonkoAuthModalProps {
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}

const USERNAME_RE = /^[A-Za-z0-9._-]{3,32}$/;

export function BonkoAuthModal({ open: openProp, onOpenChange: onOpenChangeProp }: BonkoAuthModalProps) {
  const storeOpen = useBonkoStore((s) => s.authModalOpen);
  const setStoreOpen = useBonkoStore((s) => s.setAuthModalOpen);
  const authStatus = useBonkoStore((s) => s.authStatus);
  const authBusy = useBonkoStore((s) => s.authBusy);
  const authError = useBonkoStore((s) => s.authError);
  const clearAuthError = useBonkoStore((s) => s.clearAuthError);
  const user = useBonkoStore((s) => s.user);
  const login = useBonkoStore((s) => s.login);
  const register = useBonkoStore((s) => s.register);
  const logout = useBonkoStore((s) => s.logout);

  const open = openProp ?? storeOpen;
  const onOpenChange = onOpenChangeProp ?? setStoreOpen;

  const [mode, setMode] = React.useState<'login' | 'register'>('login');
  const [username, setUsername] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [localError, setLocalError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (open) {
      setLocalError(null);
      clearAuthError();
    }
  }, [open, clearAuthError]);

  const handleModeChange = (next: string) => {
    if (next === 'login' || next === 'register') {
      setMode(next);
      setLocalError(null);
      clearAuthError();
    }
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedUser = username.trim();
    if (!USERNAME_RE.test(trimmedUser)) {
      setLocalError('Username must be 3–32 characters using letters, digits, ., _, or -.');
      return;
    }
    if (password.length < 8 || password.length > 256) {
      setLocalError('Password must be 8–256 characters.');
      return;
    }
    setLocalError(null);
    const ok =
      mode === 'login'
        ? await login(trimmedUser, password)
        : await register(trimmedUser, password);
    if (ok) {
      setPassword('');
      onOpenChange(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    onOpenChange(false);
  };

  const displayedError = localError ?? authError;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="bonko-auth-modal" className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {authStatus === 'authenticated' && user
              ? `Signed in as @${user.username}`
              : 'Bonkoai Account'}
          </DialogTitle>
          <DialogDescription>
            {authStatus === 'authenticated' && user
              ? 'Your company profile, facts, and document uploads stay saved to this account.'
              : 'Sign in or create an account so your company profile and advisor sessions persist across visits.'}
          </DialogDescription>
        </DialogHeader>

        {authStatus === 'authenticated' && user ? (
          <div className="mt-4 space-y-4">
            <div className="flex items-center gap-3 rounded-lg border border-border-subtle bg-surface-rail p-3">
              <UserCircle size={28} weight="duotone" className="text-accent-primary shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-text-primary truncate">@{user.username}</p>
                <p className="text-xs text-text-secondary">Session active</p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Close
              </Button>
              <Button
                variant="danger"
                onClick={() => void handleLogout()}
                data-testid="bonko-logout-btn"
              >
                <SignOut size={16} weight="bold" aria-hidden="true" />
                Sign out
              </Button>
            </div>
          </div>
        ) : (
          <Tabs value={mode} onValueChange={handleModeChange} className="mt-4">
            <TabsList className="w-full">
              <TabsTrigger value="login" data-testid="auth-tab-login">
                Sign in
              </TabsTrigger>
              <TabsTrigger value="register" data-testid="auth-tab-register">
                Create account
              </TabsTrigger>
            </TabsList>

            <TabsContent value={mode}>
              <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5 pt-2">
                <div className="space-y-1.5">
                  <label htmlFor="bonko-auth-username" className="block text-xs font-semibold text-text-primary">
                    Username
                  </label>
                  <Input
                    id="bonko-auth-username"
                    data-testid="bonko-auth-username"
                    autoComplete="username"
                    placeholder="e.g. ada.founder"
                    value={username}
                    disabled={authBusy}
                    onChange={(e) => setUsername(e.target.value)}
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="bonko-auth-password" className="block text-xs font-semibold text-text-primary">
                    Password
                  </label>
                  <Input
                    id="bonko-auth-password"
                    data-testid="bonko-auth-password"
                    type="password"
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    placeholder="At least 8 characters"
                    value={password}
                    disabled={authBusy}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </div>

                {displayedError ? (
                  <Alert variant="blocked" role="alert" data-testid="bonko-auth-error">
                    <AlertDescription>{displayedError}</AlertDescription>
                  </Alert>
                ) : null}

                <div className="flex justify-end gap-2 pt-2">
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={authBusy}
                    onClick={() => onOpenChange(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={authBusy}
                    data-testid="bonko-auth-submit"
                  >
                    {authBusy
                      ? 'Please wait…'
                      : mode === 'login'
                        ? 'Sign in'
                        : 'Create account'}
                  </Button>
                </div>
              </form>
            </TabsContent>
          </Tabs>
        )}
      </DialogContent>
    </Dialog>
  );
}
