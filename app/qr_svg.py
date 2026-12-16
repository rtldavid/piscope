# QR code renderer that emits a crisp, dependency-light SVG string.
# Returns None when the qrcode package is unavailable.

try:
    import qrcode
except Exception:
    qrcode = None


def _cells(matrix):
    return "".join(
        f'<rect x="{x}" y="{y}" width="1" height="1"/>'
        for y, row in enumerate(matrix)
        for x, on in enumerate(row)
        if on
    )


def qr_svg(data):
    if qrcode is None:
        return None
    qr = qrcode.QRCode(border=2, error_correction=qrcode.constants.ERROR_CORRECT_M)
    qr.add_data(data)
    qr.make(fit=True)
    matrix = qr.get_matrix()
    n = len(matrix)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {n} {n}" '
        f'width="100%" height="100%" shape-rendering="crispEdges">'
        f'<rect width="{n}" height="{n}" fill="#ffffff"/>'
        f'<g fill="#111111">{_cells(matrix)}</g></svg>'
    )
