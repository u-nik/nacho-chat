import sound from "@/assets/notification.wav";

// One player per page for the sound of a notification, loaded with the first one.
let player: HTMLAudioElement | undefined;

export function playNotificationSound(): void {
  player ??= new Audio(sound);
  player.currentTime = 0;
  player.play().catch(() => {
    // The browser does not play it (no interaction with the page yet, no audio output): the notification is shown all
    // the same.
  });
}
