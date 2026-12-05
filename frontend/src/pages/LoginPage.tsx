import { useState, type FormEvent } from "react";
import { Alert, Box, Button, Card, CircularProgress, IconButton, InputAdornment, Stack, TextField, Tooltip, Typography } from "@mui/material";
import LockRoundedIcon from "@mui/icons-material/LockRounded";
import VisibilityRoundedIcon from "@mui/icons-material/VisibilityRounded";
import VisibilityOffRoundedIcon from "@mui/icons-material/VisibilityOffRounded";
import { AxiosError } from "axios";
import { signIn, type WebUser } from "../api/client";

function errorText(error: unknown) {
  return error instanceof AxiosError
    ? error.response?.data?.error || "Could not sign in. Check your connection and try again."
    : error instanceof Error ? error.message : "Could not sign in.";
}

export function LoginPage({ onSignedIn }: { onSignedIn: (user: WebUser) => void }) {
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    setShowPassword(false);
    setBusy(true);
    try {
      const result = await signIn(identifier.trim(), password);
      setPassword("");
      onSignedIn(result.user);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box sx={{ minHeight: "100vh", display: "grid", placeItems: "center", px: 2, py: 4, bgcolor: "background.default" }}>
      <Card sx={{ width: "100%", maxWidth: 420, p: { xs: 3, sm: 4 }, borderRadius: 4 }}>
        <Stack component="form" onSubmit={submit} spacing={2.5}>
          <Box>
            <Box sx={{ width: 46, height: 46, mb: 2, borderRadius: 3, display: "grid", placeItems: "center", bgcolor: "primary.main", color: "white" }}>
              <LockRoundedIcon />
            </Box>
            <Typography variant="h5" fontWeight={750}>Sign in</Typography>
            <Typography color="text.secondary" sx={{ mt: 0.75 }}>Use the account provided by your system administrator.</Typography>
          </Box>
          {error && <Alert severity="error">{error}</Alert>}
          <TextField autoFocus fullWidth required label="Phone number or email" autoComplete="username" value={identifier} onChange={(event) => setIdentifier(event.target.value)} />
          <TextField
            fullWidth
            required
            type={showPassword ? "text" : "password"}
            label="Password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            slotProps={{
              input: {
                endAdornment: (
                  <InputAdornment position="end">
                    <Tooltip title={showPassword ? "Hide password" : "Show password"}>
                      <IconButton
                        aria-label={showPassword ? "Hide password" : "Show password"}
                        aria-pressed={showPassword}
                        edge="end"
                        type="button"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => setShowPassword((visible) => !visible)}
                      >
                        {showPassword ? <VisibilityOffRoundedIcon /> : <VisibilityRoundedIcon />}
                      </IconButton>
                    </Tooltip>
                  </InputAdornment>
                ),
              },
            }}
          />
          <Button fullWidth type="submit" size="large" variant="contained" disabled={busy}>
            {busy ? <CircularProgress size={22} color="inherit" /> : "Sign in"}
          </Button>
          <Typography variant="caption" color="text.secondary" textAlign="center">Accounts are created by an administrator on the service.</Typography>
        </Stack>
      </Card>
    </Box>
  );
}
