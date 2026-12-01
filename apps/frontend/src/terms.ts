export const TERMS_VERSION='2026-12-01';
export const requiresTermsAcceptance=(acceptedVersion:unknown)=>acceptedVersion!==TERMS_VERSION;

export const TERMS_ALLOWED=[
 'Tworzyć strony edukacyjne, portfolio i projekty, do których masz prawa.',
 'Używać własnego kodu HTML, CSS, JavaScript i PHP oraz baz danych udostępnionych dla projektu.',
 'Testować bezpieczeństwo własnych systemów albo systemów, na których testy zostały wyraźnie dozwolone.',
 'Pracować w ramach limitów konta i przechowywać kopie ważnych plików we własnym zakresie.',
];

export const TERMS_PROHIBITED=[
 'Wyłudzać haseł, podszywać się pod inne osoby lub usługi, prowadzić oszustw, spamu albo niezamówionych masowych wysyłek.',
 'Publikować lub uruchamiać malware, ransomware, botnety, ukryte koparki ani narzędzia do atakowania cudzych systemów.',
 'Uzyskiwać nieuprawniony dostęp, skanować lub przeciążać cudze systemy, omijać izolację, limity albo zabezpieczenia platformy.',
 'Przechowywać nielegalnych treści, materiałów naruszających prawa autorskie, prywatnych danych bez podstawy lub cudzych haseł i sekretów.',
 'Używać w nazwie projektu wulgaryzmów, mowy nienawiści, obelg ani nazwisk polityków i osób publicznych.',
 'Zakłócać działania platformy albo utrudniać korzystanie z niej innym użytkownikom.',
];
