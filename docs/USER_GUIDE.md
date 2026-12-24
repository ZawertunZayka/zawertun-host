# ZSTI Host — instrukcja ucznia

Platforma służy szkolnym projektom PHP i stronom statycznym. Dostęp wymaga zatwierdzonego konta szkoły oraz zaakceptowania aktualnego regulaminu. Operator ustala dostępne zasoby, a ich bieżące wartości pokazuje panel.

## Pierwsze logowanie

Po włączeniu szkolnej integracji wybierz **Zaloguj przez Microsoft**. Sprawdź adres strony Microsoft i użyj konta w domenie `zstigliwicepl.onmicrosoft.com`. Hasło szkolne wpisuj wyłącznie w witrynie Microsoft. Panel hostingu nie pobiera tego hasła. Pierwsze poprawne logowanie tworzy konto użytkownika. Jeśli szkoła ograniczy dostęp do grupy uczniów, konto musi należeć do tej grupy.

Jeżeli masz już projekty w Zawertun Host, najpierw wybierz **Połącz istniejące konto Zawertun Host**. Podaj dotychczasowe dane hostingu, a następnie potwierdź szkolną tożsamość w Microsoft. Powiązanie zachowuje identyfikator konta i projekty. Zwykłe pierwsze logowanie Microsoft tworzy osobne konto. W razie pomyłki poproś operatora o pomoc, zamiast usuwać projekty lub próbować samodzielnego scalania.

Alternatywną rejestrację szkolnym e-mailem operator udostępnia po uzgodnieniu ze szkołą. Ustal wtedy osobne hasło hostingu i potwierdź link otrzymany na szkolną skrzynkę. Link odzyskania hasła dotyczy lokalnego hasła hostingu. Hasłem Microsoft i szkolnym MFA zarządza szkoła.

## Tworzenie i obsługa projektu

Wybierz typ PHP albo stronę statyczną, nazwę oraz wolny poddomenowy identyfikator. Nowe PHP korzysta z osobnego kontenera. Nowe strony statyczne udostępniają pliki bez kontenera i terminala. Istniejące projekty w dawnym trybie zachowują swoje narzędzia. Dostępne narzędzia zależą od wybranego trybu.

W profilu szkolnym możesz mieć do dwóch stron i łącznie 512 MiB na ich pliki. Miejsce zajmują zapisane dane obu stron. W starszym trybie dysk jest przydzielany osobno na projekt. Panel pokazuje aktywne limity. Utworzenie projektu zależy też od liczby wolnych miejsc na platformie i stanu serwera.

Plik startowy strony umieść jako `index.html` albo `index.php`. Menedżer plików pozwala tworzyć katalogi, edytować kod i przesyłać pliki. Pojedynczy przesyłany lub pobierany plik ma limit 20 MiB, a edytor kodu obsługuje pliki UTF-8 do 2 MiB. Rozpakowanie ZIP ma dodatkowo limit 1000 wpisów i 100 MiB łącznie po rozpakowaniu. Archiwum nie może zawierać ścieżek wychodzących poza projekt ani specjalnych plików. Przy dużej trwającej operacji poczekaj na jej zakończenie przed kolejną próbą przesyłania.

Zatrzymanie projektu powoduje niedostępność strony do ponownego uruchomienia. Przed usunięciem pobierz potrzebne pliki i eksport baz. Potwierdzenie usunięcia obejmuje projekt i jego bazy. Ewentualne archiwum techniczne operatora nie zastępuje własnej kopii.

## WordPress

Jeśli administrator udostępnił szablon, wybierz **PHP 8.3** oraz **WordPress po polsku**. Podaj tytuł strony w polu nazwy projektu, osobny login, adres e-mail i nowe hasło do WordPressa. Nie używaj hasła szkolnego. Po utworzeniu strony dodaj do jej adresu `/wp-admin/` i zaloguj się danymi WordPressa. Hosting nie zapewnia wysyłki linku do zmiany hasła.

WordPress wykorzystuje jedno miejsce PHP, jedną bazę i część dysku konta. Instalacja wymaga 200 MiB wolnego miejsca i miejsca na 5000 plików. Nie zastępuje istniejącej strony. Jeśli instalacja została przerwana, sprawdź listę projektów i skontaktuj się z pomocą przed kolejną próbą.

## Bazy i współpraca

W projekcie kontenerowym można utworzyć bazy do limitu wyświetlanego przez panel. Dane połączenia i phpMyAdmin znajdziesz w sekcji baz. W PHP używaj hosta bazy pokazanego przez panel, a nie `localhost`. Hasła trzymaj w plikach konfiguracyjnych poza publicznie udostępnianą zawartością i nie zapisuj ich w publicznym repozytorium.

Właściciel może dodać współpracownika i nadać mu wybrane uprawnienia. Udostępniaj tylko potrzebne czynności. Uprawnienie do plików lub terminala pozwala modyfikować kod i odczytywać umieszczone w nim konfiguracje. Odebranie dostępu jest sprawdzane po stronie serwera, także podczas otwartego terminala.

## Terminal i przesyłanie plików

Terminal działa w środowisku danego projektu i wymaga odpowiedniego uprawnienia. Limity RAM, CPU, procesów i dysku dotyczą także poleceń uruchamianych ręcznie. Zakończenie sesji lub odebranie uprawnień zamyka dostęp terminala.

SFTP używa klucza publicznego. Zachowaj klucz prywatny wyłącznie na swoim urządzeniu. Port SFTP serwera jest przypisany do loopback. Zdalny klient wymaga zatwierdzonej przez operatora prywatnej ścieżki dostępu, przykładowo uzgodnionego tunelu. Adres `127.0.0.1` z panelu sam w sobie nie jest publicznym adresem do połączenia z dowolnego komputera. Przeglądarkowy net2ftp jest wyłączony do zakończenia odbioru bezpieczeństwa. Korzystaj z podstawowego menedżera plików albo zatwierdzonego dostępu SFTP.

## Pomoc i bezpieczeństwo

Sekcja **Pomoc** pozostaje dostępna do kontaktu z administratorem. Platforma nie udostępnia czatu między użytkownikami ani połączeń audio. Nie przesyłaj w zgłoszeniach haseł i tokenów.

W ustawieniach konta możesz przejrzeć aktywne sesje i zakończyć wybrane logowania. Po użyciu wspólnego komputera wyloguj się. Zresetowanie lokalnego hasła przez link odzyskiwania lub powiązanie konta odwołuje wcześniejsze sesje. Samodzielne usunięcie konta utworzonego wyłącznie przez Entra wymaga obecnie audytowanego zgłoszenia do obsługi; nigdy nie podawaj obsłudze hasła szkolnego.

Publiczne strony `/status`, `/report-abuse`, `/privacy` i `/terms` są dostępne bez logowania. Nadużycie na hostowanej stronie zgłoś formularzem albo pod istniejący kontakt techniczny `lekse2122@gmail.com`. Sprawy dotyczące szkolnego konta Microsoft kieruj do administratora szkoły.
