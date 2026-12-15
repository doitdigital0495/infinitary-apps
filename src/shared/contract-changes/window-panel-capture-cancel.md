A first mate may cancel its pending `capture-panel` ask by sending that ask again with the same id and `cancel: true`.
It sends the cancellation only to a window that lists this change; an older window keeps its own capture deadline.
