try:
    from .italian import (
        CIGRecognizer,
        CodiceFiscaleRecognizer,
        IBANRecognizer,
        PartitaIvaRecognizer,
        StructuredRecognizerResult,
        get_presidio_recognizers,
        get_structured_recognizers,
    )
except ImportError:  # Docker imports recognizers as a top-level package.
    from recognizers.italian import (
        CIGRecognizer,
        CodiceFiscaleRecognizer,
        IBANRecognizer,
        PartitaIvaRecognizer,
        StructuredRecognizerResult,
        get_presidio_recognizers,
        get_structured_recognizers,
    )

__all__ = [
    "CIGRecognizer",
    "CodiceFiscaleRecognizer",
    "IBANRecognizer",
    "PartitaIvaRecognizer",
    "StructuredRecognizerResult",
    "get_presidio_recognizers",
    "get_structured_recognizers",
]
