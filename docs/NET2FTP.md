# Stan integracji Net2FTP

Net2FTP jest domyślnie wyłączony i nie jest dopuszczony do użycia w produkcji. Test w Chromium wykazał, że sandboxowany iframe nie wysyła cookie `SameSite=Strict` w kolejnym żądaniu formularza z nieprzezroczystym origin. Usunięcie ograniczenia `allow-same-origin` osłabiłoby izolację, dlatego nie włączono go jako obejścia.

Kod zachowuje ograniczone obrazy, poświadczenia SFTP przypisane do projektu i odseparowane sieci. Próba w AlmaLinux 9 potwierdziła połączenie SFTP wewnątrz obrazu, zapis i odczyt pliku, odmowę błędnego hasła, chroot, read-only rootfs i brak OOM. To sprawdza komponenty kontenerowe, ale nie rozwiązuje uwierzytelnienia przeglądarki.

Brama konfiguracji serwera wymaga `NET2FTP_ENABLED=true` wyłącznie w jednorazowym stosie oznaczonym `ZAWERTUN_DISPOSABLE_STACK=true`. W zwykłym uruchomieniu backend nie startuje Net2FTP, a API zwraca `NET2FTP_UNAVAILABLE`. Interfejs po polsku wyjaśnia blokadę. Wbudowany menedżer plików i natywne SFTP pozostają dostępne.

Aby ponownie rozważyć tę funkcję, należy zaprojektować osobny przepływ sesji Net2FTP z ochroną CSRF, limitem czasu powiązanym z aktualną sesją panelu oraz ponownie sprawdzić sandbox i CSP w rzeczywistej przeglądarce. Nie dodawaj `allow-same-origin` i nie przekazuj do usługi cookie platformy, sekretów ani dowolnego celu SFTP. Testy regresyjne znajdują się w `tests/browser/sandbox-cookie.mjs` i `tests/browser/real-stack.mjs`.
