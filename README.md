# ZSTI Host

ZSTI Host rozwija Zawertun Host jako szkolny hosting PHP i stron statycznych dla uczniów ZSTI Gliwice. Panel jest napisany w React, API w Fastify/TypeScript, dane platformy w PostgreSQL, a bazy projektów w MariaDB.

Na żądanie operatora usunięto czat użytkowników i połączenia audio. Pomoc techniczna pozostaje dostępna. Aktualizacja zachowuje historyczne dane w istniejącej bazie.

Gałąź `rust-core` kontynuuje prace na bazie `production-ready`: eksperymentalne biblioteki Rust, conditional/Range Static Service i atomowe limity200/100. Docelowy profil to300 kont,200 statycznych i100 PHP z dynamicznym budżetem; nie został jeszcze potwierdzony pełnym testem. Nowa architektura i jej granice są w [ARCHITECTURE.md](ARCHITECTURE.md). Wyniki odbioru i ograniczenia są opisane w [STATUS.md](STATUS.md), a priorytety w [ROADMAP.md](ROADMAP.md).

Interfejs i zasady ponownego użycia komponentów: [DESIGN.md](DESIGN.md).

## Konfiguracja i operacje

- [Instalacja AlmaLinux 9 i Rocky Linux 9](docs/RHEL9.md)
- [Ubuntu Server 24.04/26.04 — instalator w odbiorze, nie produkcyjny](docs/UBUNTU.md)
- [Szkolny Microsoft Entra ID, powiązanie starych kont i login awaryjny](docs/MICROSOFT_ENTRA.md)
- [Migracja i rollback](docs/MIGRATION.md)
- [Aktualizacja istniejącej instalacji](docs/UPDATES.md)
- [Kopie i odtwarzanie](docs/BACKUPS.md)
- [Cloudflare Tunnel](docs/CLOUDFLARE_TUNNEL.md)
- [WordPress po polsku — przygotowanie pakietu offline](docs/WORDPRESS.md)
- [Instrukcja ucznia](docs/USER_GUIDE.md)
- [Administracja](docs/ADMINISTRATION.md)
- [Audyt](AUDIT.md), [bezpieczeństwo](SECURITY.md) i [historia zmian](CHANGELOG.md)

Instalator systemowy wymaga czystego, dedykowanego hosta i uprawnień administratora. AlmaLinux/Rocky używa DNF i SELinux Enforcing. Ścieżka Ubuntu ma oddzielny instalator oparty o AppArmor, którego nie wolno używać produkcyjnie przed zakończeniem testów VM opisanych w `STATUS.md`. Włączenie logowania szkolnego oraz przełączenie istniejącego ruchu następuje po testach operatora.

## Sprawdzenie kodu

```sh
cd apps/backend
npm ci
npm run check
npm test
cd ../frontend
npm ci
npm run typecheck
npm run build
cd ../..
python3 -m unittest discover -s tests -p 'test_*.py'
```

Integracje logowania z PostgreSQL są uruchamiane w CI na oddzielnej, jednorazowej bazie. Dodatkowe środowiska do prób infrastruktury muszą mieć odrębne dane i sekrety.

`scripts/init-env.py` tworzy chroniony plik środowiska dla nowej instalacji. Konfiguracja zastanej instalacji i ENCRYPTION_KEY wymagają zachowania przy aktualizacji.
