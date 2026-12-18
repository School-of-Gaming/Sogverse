"use client";

import { useState } from "react";
import { Link } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { Heading } from "@sog/ui";
import { ArrowLeft } from "lucide-react";
import { z } from "zod";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardFooter, CardHeader } from "@/components/ui/card";
import { authStepHref } from "@/lib/navigation/return-target";

export function ForgotPasswordForm() {
  const t = useTranslations('auth');
  const c = useTranslations('common');
  // Built here rather than at module level so its refusal is in the reader's
  // language.
  const forgotPasswordSchema = z.object({
    email: z.string().email(t('validation.emailInvalid')),
  });
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsLoading(true);

    try {
      const validatedData = forgotPasswordSchema.parse({ email });

      const response = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: validatedData.email }),
      });

      if (!response.ok) {
        setError(c('unexpectedError'));
        return;
      }

      setSuccess(true);
    } catch (err) {
      if (err instanceof z.ZodError) {
        setError(err.errors[0].message);
      } else {
        setError(c('unexpectedError'));
      }
    } finally {
      setIsLoading(false);
    }
  };

  if (success) {
    return (
      <Card className="w-full max-w-md">
        <CardHeader className="space-y-1 text-center">
          <Heading level={1} step="section" align="center">{t('forgotPassword.checkEmailTitle')}</Heading>
          <CardDescription>
            {t('forgotPassword.checkEmailDescription', { email })}
          </CardDescription>
        </CardHeader>
        <CardFooter className="flex flex-col space-y-4">
          <Link
            href={authStepHref("login", null)}
            className={buttonVariants({ variant: "outline", className: "w-full" })}
          >
            <ArrowLeft className="mr-2 h-4 w-4" />
            {c('backToLogin')}
          </Link>
        </CardFooter>
      </Card>
    );
  }

  return (
    <Card className="w-full max-w-md">
      <CardHeader className="space-y-1">
        <Heading level={1} step="section" align="center">{t('forgotPassword.title')}</Heading>
        <CardDescription className="text-center">
          {t('forgotPassword.description')}
        </CardDescription>
      </CardHeader>
      <form onSubmit={handleSubmit}>
        <CardContent className="space-y-4">
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <Field label={c('email')} htmlFor="email">
            <Input
              id="email"
              type="email"
              placeholder={t('forgotPassword.emailPlaceholder')}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={isLoading}
              required
            />
          </Field>
        </CardContent>
        <CardFooter className="flex flex-col space-y-4">
          <Button type="submit" className="w-full" disabled={isLoading}>
            {isLoading ? c('sending') : t('forgotPassword.sendResetLink')}
          </Button>
          <Link
            href={authStepHref("login", null)}
            className="flex items-center justify-center text-sm text-muted-foreground hover:text-act"
          >
            <ArrowLeft className="mr-2 h-4 w-4" />
            {c('backToLogin')}
          </Link>
        </CardFooter>
      </form>
    </Card>
  );
}
