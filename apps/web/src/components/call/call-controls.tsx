import { ChevronUp, Mic, MicOff, MonitorUp, PhoneOff, Video, VideoOff } from "lucide-react";
import { Fragment } from "react";
import { useHotkeyLabel } from "@/components/hotkeys/use-hotkey-label";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CALL_DEVICES, useCallStore } from "@/lib/call-session";
import { inDesktopApp } from "@/lib/desktop";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import { useCallControls } from "./use-call-controls";

interface CallControlsProps {
  // In the compact view the buttons are smaller and the choice of devices stays in the call's own view.
  compact?: boolean;
}

// Microphone with the choice of devices, camera, screen and leaving: buttons in the Tab order, the microphone also
// with its keyboard shortcut.
export function CallControls({ compact = false }: CallControlsProps) {
  const texts = useMessages().call;
  const controls = useCallControls();
  const keys = useHotkeyLabel("call.microphone");
  const live = useCallStore((state) => state.status === "live" || state.status === "reconnecting");
  const microphone = useCallStore((state) => state.microphone);
  const camera = useCallStore((state) => state.camera);
  const screen = useCallStore((state) => state.screen);
  const size = compact ? "icon" : "iconLg";
  const microphoneLabel = microphone ? texts.microphoneOn : texts.microphoneOff;
  const cameraLabel = camera ? texts.cameraOn : texts.cameraOff;
  const screenLabel = screen ? texts.screenOn : texts.screenOff;
  return (
    <div className="flex items-center gap-2" data-testid="call-controls">
      <div className="flex">
        <Button
          variant="secondary"
          size={size}
          join={compact ? "none" : "start"}
          aria-label={microphoneLabel}
          title={keys === null ? microphoneLabel : `${microphoneLabel} (${keys})`}
          disabled={!live}
          onClick={controls.microphone}
          data-testid="call-microphone"
          data-on={microphone}
        >
          {microphone ? <Mic aria-hidden="true" /> : <MicOff aria-hidden="true" className="text-danger" />}
        </Button>
        {!compact && <DeviceMenu disabled={!live} />}
      </div>
      <Button
        variant="secondary"
        size={size}
        aria-label={cameraLabel}
        title={cameraLabel}
        disabled={!live}
        onClick={controls.camera}
        data-testid="call-camera"
        data-on={camera}
      >
        {camera ? <Video aria-hidden="true" /> : <VideoOff aria-hidden="true" />}
      </Button>
      {/* A phone's browser cannot share its screen, and the desktop app does not offer it (specification 9). */}
      {!inDesktopApp() && typeof navigator.mediaDevices?.getDisplayMedia === "function" && (
        <Button
          variant={screen ? "primary" : "secondary"}
          size={size}
          aria-label={screenLabel}
          title={screenLabel}
          disabled={!live}
          onClick={controls.screen}
          data-testid="call-screen"
          data-on={screen}
        >
          <MonitorUp aria-hidden="true" />
        </Button>
      )}
      <Button
        variant="danger"
        size={size}
        aria-label={texts.leave}
        title={texts.leave}
        onClick={controls.leave}
        data-testid="call-leave"
      >
        <PhoneOff aria-hidden="true" />
      </Button>
    </div>
  );
}

// Which microphone, camera and speaker the call uses; the browser names them once the person allowed one of them.
function DeviceMenu({ disabled }: { disabled: boolean }) {
  const texts = useMessages().call;
  const controls = useCallControls();
  const devices = useCallStore((state) => state.devices);
  const chosen = useCallStore((state) => state.chosen);
  const kinds = CALL_DEVICES.filter((kind) => devices[kind].length > 0);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={texts.devices}
        title={texts.devices}
        disabled={disabled}
        className={cn(buttonVariants({ variant: "secondary", size: "iconLgNarrow", join: "end" }))}
        data-testid="call-devices"
      >
        <ChevronUp aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" data-testid="call-devices-content">
        {kinds.map((kind, index) => (
          <Fragment key={kind}>
            {index > 0 && <DropdownMenuSeparator />}
            <DropdownMenuLabel>{texts.device[kind]}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={chosen[kind] ?? "default"}
              onValueChange={(deviceId) => controls.device(kind, deviceId)}
            >
              {devices[kind].map((device, position) => (
                <DropdownMenuRadioItem
                  key={device.deviceId}
                  value={device.deviceId}
                  data-testid="call-device"
                  data-kind={kind}
                >
                  {device.label === "" ? `${texts.device[kind]} ${position + 1}` : device.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </Fragment>
        ))}
        {kinds.length === 0 && <DropdownMenuLabel>{texts.defaultDevice}</DropdownMenuLabel>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
