import { TriangleAlert } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useState } from "react";
import { FormField } from "@/components/form/form-field";
import { SpaceIcon } from "@/components/space/space-icon";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { components } from "@/lib/api/schema";
import {
  type ConnectProblem,
  chosenAtFirst,
  keptChoice,
  missing,
  rememberedChoice,
  shownAtTheEnd,
  toggled,
} from "@/lib/connect-application";
import { readSessionText, writeSessionText } from "@/lib/storage";
import { useMessages } from "@/messages";

type Schemas = components["schemas"];

// Where the decision goes (apps/server/internal/auth/authorize.go).
const CONFIRM_PATH = "/auth/authorize/confirm";

interface ConnectFormProps {
  request: string;
  asked: Schemas["ApplicationRequest"];
  account: Schemas["Account"];
  problem: ConnectProblem | undefined;
  signInHref: string;
}

// Who asks, where the answer goes, and what the person allows. The decision is a form that the browser sends as a
// navigation of the whole page: api answers with the way back to the application, with a code no script of the page
// sees (docs/specification.md 5.3). Refusing is a decision too, and the application learns of it.
export function ConnectForm({ request, asked, account, problem, signInHref }: ConnectFormProps) {
  const texts = useMessages().connectApplication;
  // Where api led back here after a decision, the page goes on with what was chosen. Only this tab says what that was,
  // never the address: a link could otherwise come with the right to write switched on.
  const [before] = useState(() =>
    problem === undefined ? null : rememberedChoice(readSessionText("connect-choice"), request, account.id),
  );
  const [chosen, setChosen] = useState(() => chosenAtFirst(asked.spaces, before?.spaces));
  const [write, setWrite] = useState(before?.write ?? false);
  const [password, setPassword] = useState("");
  // Once the person wanted to allow, here or before api led back, the page says what is missing.
  const [tried, setTried] = useState(problem === "spaces" || problem === "password_required");
  const lacks = missing(chosen, asked.confirmation, password);
  const [sent, setSent] = useState(false);
  const { name, host } = asked.application;
  const mayAllow = asked.confirmation !== "sign_in" && asked.spaces.some((space) => space.access === "open");

  // The browser may bring the page back as it was left, with the decision already sent.
  useEffect(() => {
    const again = () => setSent(false);
    window.addEventListener("pageshow", again);
    return () => window.removeEventListener("pageshow", again);
  }, []);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    const { submitter } = event.nativeEvent as SubmitEvent;
    const allows = !(submitter instanceof HTMLButtonElement) || submitter.value === "allow";
    if (sent || (allows && (lacks.spaces || lacks.password))) {
      event.preventDefault();
      setTried(true);
      return;
    }
    if (allows) {
      writeSessionText("connect-choice", keptChoice({ request, account: account.id, spaces: chosen, write }));
    }
    // Only once the browser has read the form: a disabled button would leave its decision out.
    setTimeout(() => setSent(true));
  };

  return (
    <form
      method="post"
      action={CONFIRM_PATH}
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-6"
      data-testid="connect-application-form"
    >
      <input type="hidden" name="request" value={request} />
      <input type="hidden" name="account" value={account.id} />
      {chosen.map((id) => (
        <input key={id} type="hidden" name="space" value={id} />
      ))}
      {write && <input type="hidden" name="write" value="true" />}

      <div className="flex flex-col gap-4">
        {problem === "account" && <Warning testId="connect-application-changed">{texts.problems.account}</Warning>}
        <p data-testid="connect-application-question">{texts.question(name, account.email)}</p>
        <dl className="flex flex-col gap-3 rounded-surface border border-border p-4">
          <Fact term={texts.from} testId="connect-application-host">
            {host ?? texts.named}
          </Fact>
          <Fact term={texts.back} testId="connect-application-return">
            {asked.returnsToDevice ? texts.device(asked.returnHost) : asked.returnHost}
          </Fact>
        </dl>
        {asked.returnsToDevice ? (
          <Warning testId="connect-application-device">{texts.deviceWarning}</Warning>
        ) : (
          <p className="text-muted">{texts.startedByYou}</p>
        )}
      </div>

      {/* Whoever has to sign in again first comes back to a new page: a choice made here would be lost. */}
      {asked.confirmation !== "sign_in" && (
        <>
          <SpaceChoice
            spaces={asked.spaces}
            chosen={chosen}
            onToggle={(id) => setChosen((before) => toggled(before, id))}
            missing={tried && lacks.spaces}
          />
          <WriteChoice checked={write} onCheckedChange={setWrite} />
          <p className="text-muted" data-testid="connect-application-reads">
            {texts.reads(name)}
          </p>
        </>
      )}

      {asked.confirmation === "password" && mayAllow && (
        <PasswordField
          value={password}
          onChange={setPassword}
          error={password !== "" ? null : tried ? "required" : problem === "password" ? "wrong" : null}
        />
      )}

      <div className="flex flex-col gap-3">
        {asked.confirmation === "sign_in" ? (
          <p className="text-muted" data-testid="connect-application-sign-in">
            {texts.signInAgain}
          </p>
        ) : (
          shownAtTheEnd(problem) && (
            <p
              role="alert"
              className="text-caption text-danger"
              data-testid="connect-application-problem"
              data-code={problem}
            >
              {texts.problems[problem]}
            </p>
          )
        )}
        <div className="flex flex-wrap gap-3">
          {asked.confirmation === "sign_in" && (
            <a href={signInHref} className={buttonVariants()} data-testid="connect-application-sign-in-link">
              {texts.signIn}
            </a>
          )}
          {/* The first button of the form is the one Enter in the password field presses. */}
          {mayAllow && (
            <Button type="submit" name="decision" value="allow" disabled={sent} data-testid="connect-application-allow">
              {texts.allow}
            </Button>
          )}
          <Button
            type="submit"
            variant="secondary"
            name="decision"
            value="deny"
            disabled={sent}
            data-testid="connect-application-refuse"
          >
            {texts.refuse}
          </Button>
        </div>
        <p className="text-caption text-muted">{texts.ends}</p>
      </div>
    </form>
  );
}

function Warning({ children, testId }: { children: ReactNode; testId: string }) {
  return (
    <p
      role="alert"
      className="flex items-start gap-3 rounded-control border border-warning bg-warning/10 p-3"
      data-testid={testId}
    >
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
      {children}
    </p>
  );
}

function Fact({ term, children, testId }: { term: string; children: ReactNode; testId: string }) {
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-caption text-muted">{term}</dt>
      <dd className="text-label wrap-anywhere" data-testid={testId}>
        {children}
      </dd>
    </div>
  );
}

interface PasswordFieldProps {
  value: string;
  onChange: (value: string) => void;
  // `required` before sending, `wrong` when the server did not take it.
  error: "required" | "wrong" | null;
}

function PasswordField({ value, onChange, error }: PasswordFieldProps) {
  const texts = useMessages().connectApplication;
  return (
    <FormField
      label={texts.password}
      error={error === null ? null : error === "wrong" ? texts.problems.password : texts.problems.password_required}
      errorCode={error}
      testId="connect-application-password"
    >
      {(control) => (
        <Input
          {...control}
          type="password"
          name="password"
          autoComplete="current-password"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          data-testid="connect-application-password"
        />
      )}
    </FormField>
  );
}

interface SpaceChoiceProps {
  spaces: Schemas["ApplicationRequestSpace"][];
  chosen: string[];
  onToggle: (id: string) => void;
  missing: boolean;
}

function SpaceChoice({ spaces, chosen, onToggle, missing }: SpaceChoiceProps) {
  const texts = useMessages().connectApplication;
  const id = useId();
  const open = spaces.some((space) => space.access === "open");
  return (
    <fieldset className="flex min-w-0 flex-col gap-2" aria-describedby={missing ? `${id}-error` : undefined}>
      <legend className="pb-2 text-label">{texts.spaces}</legend>
      {spaces.length > 0 && (
        <ul className="flex flex-col divide-y divide-border rounded-surface border border-border">
          {spaces.map((space) => {
            const optionId = `${id}-${space.id}`;
            const closed = space.access !== "open";
            return (
              <li
                key={space.id}
                className="flex items-center gap-3 px-3"
                data-testid="connect-application-space"
                data-access={space.access}
              >
                <Checkbox
                  id={optionId}
                  checked={chosen.includes(space.id)}
                  onCheckedChange={() => onToggle(space.id)}
                  disabled={closed}
                  aria-describedby={closed ? `${optionId}-access` : undefined}
                />
                <SpaceIcon name={space.name} id={space.id} icon={space.icon} src={space.iconUrl ?? null} size="sm" />
                <div className="flex min-h-12 min-w-0 flex-1 flex-col justify-center py-2">
                  <Label htmlFor={optionId} className="min-w-0 wrap-anywhere">
                    {space.name}
                  </Label>
                  {closed && (
                    <span id={`${optionId}-access`} className="text-caption text-muted">
                      {space.access === "guest" ? texts.guest : texts.closed}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {!open && (
        <p className="text-muted" data-testid="connect-application-none-open">
          {texts.noneOpen}
        </p>
      )}
      {missing && open && (
        <p
          id={`${id}-error`}
          role="alert"
          className="text-caption text-danger"
          data-testid="connect-application-spaces-error"
        >
          {texts.problems.spaces}
        </p>
      )}
    </fieldset>
  );
}

function WriteChoice({ checked, onCheckedChange }: { checked: boolean; onCheckedChange: (checked: boolean) => void }) {
  const texts = useMessages().connectApplication;
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4 rounded-surface border border-border p-4">
      <div className="flex min-w-0 flex-col gap-1">
        <Label htmlFor={id}>{texts.write}</Label>
        <p id={`${id}-hint`} className="text-caption text-muted">
          {texts.writeHint}
        </p>
      </div>
      <Switch
        id={id}
        aria-describedby={`${id}-hint`}
        checked={checked}
        onCheckedChange={onCheckedChange}
        data-testid="connect-application-write"
      />
    </div>
  );
}
