#!/bin/sh
# Kopiert die Sicherungen aus dem Cluster an ein Ziel außerhalb, verschlüsselt mit rclone crypt
# (docs/spezifikation.md 7.4): Inhalte und Namen sind dort ohne CRYPT_PASSWORD und CRYPT_SALT nicht lesbar.
# Das Ziel ist ein Spiegel: Was im Cluster nach RETENTION_DAYS Tagen geht, geht auch dort. Die Remotes
# backup: und offsite: kommen aus der Umgebung (RCLONE_CONFIG_*), ebenso BUCKETS.
set -eu

# rclone erwartet die Passwörter in seiner eigenen Verschleierung, nicht im Klartext.
RCLONE_CONFIG_OFFSITE_PASSWORD=$(rclone obscure "$CRYPT_PASSWORD")
RCLONE_CONFIG_OFFSITE_PASSWORD2=$(rclone obscure "$CRYPT_SALT")
export RCLONE_CONFIG_OFFSITE_PASSWORD RCLONE_CONFIG_OFFSITE_PASSWORD2

for bucket in $BUCKETS; do
  # Geprüft wird nur, was vor dem Abgleich da war: Das WAL wächst rund um die Uhr, und was während des Abgleichs
  # dazukommt, holt erst der nächste Lauf. Fünf Minuten Abstand gleichen Uhren aus, die nicht ganz gleich gehen.
  before=$(date -u -d "@$(($(date +%s) - 300))" +%Y-%m-%dT%H:%M:%S)
  # WAL, Vollsicherungen und Dateien ändern sich nicht mehr, wenn sie einmal da sind.
  rclone sync "backup:$bucket" "offsite:$bucket" --size-only --stats-one-line --stats 1m
  # Verschlüsselt gibt es keine gemeinsame Prüfsumme; rclone meldet das als ERROR und vergleicht nach Größe.
  # Ob etwas fehlt oder abweicht, sagt der Rückgabewert.
  rclone check "backup:$bucket" "offsite:$bucket" --size-only --one-way --min-age "$before"
done
echo "Sicherungen außerhalb abgeglichen: $BUCKETS"
