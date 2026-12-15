from __future__ import annotations


def test_health_reports_libreoffice_and_pyuno(client):
    response = client.get("/health")
    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["libreofficeVersion"].startswith("LibreOffice ")
    assert payload["pyunoReady"] is True
