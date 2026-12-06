import os
import json
import psycopg2
from psycopg2.extras import execute_values

DATABASE_URL = os.environ.get("DATABASE_URL", "")

# Ultimo error de base de datos, para poder verlo desde /auth-guardar y
# /auth-cargar sin tener que abrir los logs de Render.
ESTADO = {"error": ""}

def ultimo_error():
    return ESTADO["error"]

def _set_error(msg):
    ESTADO["error"] = msg
    print(f"[db] {msg}")

def _get_conn():
    if not DATABASE_URL:
        _set_error("sin DATABASE_URL en el entorno")
        return None
    try:
        ESTADO["error"] = ""
        return psycopg2.connect(DATABASE_URL)
    except Exception as e:
        _set_error(f"conexion: {e}")
        return None

def inicializar_db():
    conn = _get_conn()
    if not conn:
        print("[db] Sin DATABASE_URL, modo JSON nomas")
        return
    try:
        cur = conn.cursor()
        cur.execute("""
            CREATE TABLE IF NOT EXISTS facturas (
                id SERIAL PRIMARY KEY,
                numero TEXT,
                sucursal TEXT,
                vendedor TEXT,
                ruc TEXT,
                timbrado TEXT,
                fecha_emision TEXT,
                total_exentas NUMERIC DEFAULT 0,
                total_iva5 NUMERIC DEFAULT 0,
                total_iva10 NUMERIC DEFAULT 0,
                total_general NUMERIC DEFAULT 0,
                qr_content TEXT,
                raw JSONB,
                creado_en TIMESTAMP DEFAULT NOW()
            )
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS items (
                id SERIAL PRIMARY KEY,
                factura_id INTEGER REFERENCES facturas(id) ON DELETE CASCADE,
                codigo INTEGER,
                codigo_barras TEXT,
                descripcion TEXT,
                cantidad NUMERIC DEFAULT 0,
                precio_unitario NUMERIC DEFAULT 0,
                precio_total NUMERIC DEFAULT 0,
                tipo_iva TEXT
            )
        """)
        # Sesion de WhatsApp: se guarda en Postgres (y no en /tmp) para que
        # NO haya que escanear el QR de nuevo en cada deploy.
        cur.execute("""
            CREATE TABLE IF NOT EXISTS kv_auth (
                clave TEXT PRIMARY KEY,
                valor TEXT
            )
        """)
        conn.commit()
        cur.close()
        print("[db] Tablas creadas OK")
        ESTADO["error"] = ""
    except Exception as e:
        _set_error(f"creando tablas: {e}")
    finally:
        conn.close()

def guardar_factura(datos):
    conn = _get_conn()
    if not conn:
        return None
    try:
        cur = conn.cursor()
        cur.execute("""
            INSERT INTO facturas (numero, sucursal, vendedor, ruc, timbrado,
                fecha_emision, total_exentas, total_iva5, total_iva10,
                total_general, qr_content, raw)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING id
        """, (
            datos.get("numeroFactura"),
            datos.get("sucursal"),
            datos.get("nombreVendedor"),
            datos.get("ruc"),
            datos.get("timbrado"),
            datos.get("fechaEmision"),
            datos.get("totalExentas", 0),
            datos.get("totalIva5", 0),
            datos.get("totalIva10", 0),
            datos.get("totalGeneral", 0),
            datos.get("qrContent"),
            json.dumps(datos, ensure_ascii=False),
        ))
        factura_id = cur.fetchone()[0]

        items = datos.get("items", [])
        if items:
            def _val(it, keys, default=0):
                for k in keys:
                    v = it.get(k)
                    if v is not None and v != "":
                        return v
                return default

            execute_values(cur, """
                INSERT INTO items (factura_id, codigo, codigo_barras, descripcion,
                    cantidad, precio_unitario, precio_total, tipo_iva)
                VALUES %s
            """, [
                (
                    factura_id,
                    _val(it, ["codigo"]),
                    _val(it, ["codigo_barras", "codigoBarras"], ""),
                    _val(it, ["descripcion"], ""),
                    _val(it, ["cantidad"], 1),
                    _val(it, ["precio_unitario", "precioUnitario"]),
                    _val(it, ["precio_total", "precioTotal", "subtotal"]),
                    _val(it, ["tipo_iva", "tipoIva"], ""),
                )
                for it in items
            ])

        conn.commit()
        cur.close()
        print(f"[db] Factura #{factura_id} guardada OK")
        return factura_id
    except Exception as e:
        print(f"[db] Error guardando factura: {e}")
        conn.rollback()
        return None
    finally:
        conn.close()

def listar_facturas(sucursal=None, limite=100):
    conn = _get_conn()
    if not conn:
        return []
    try:
        cur = conn.cursor()
        if sucursal:
            cur.execute("""
                SELECT id, numero, sucursal, vendedor, fecha_emision,
                    total_general, creado_en
                FROM facturas WHERE sucursal = %s
                ORDER BY creado_en DESC LIMIT %s
            """, (sucursal, limite))
        else:
            cur.execute("""
                SELECT id, numero, sucursal, vendedor, fecha_emision,
                    total_general, creado_en
                FROM facturas ORDER BY creado_en DESC LIMIT %s
            """, (limite,))
        rows = cur.fetchall()
        cur.close()
        return [
            {
                "id": r[0], "numero": r[1], "sucursal": r[2],
                "vendedor": r[3], "fecha": r[4], "total": float(r[5]),
                "creado_en": str(r[6]),
            }
            for r in rows
        ]
    except Exception as e:
        print(f"[db] Error listando: {e}")
        return []
    finally:
        conn.close()

def obtener_factura(factura_id):
    conn = _get_conn()
    if not conn:
        return None
    try:
        cur = conn.cursor()
        cur.execute("""
            SELECT id, numero, sucursal, vendedor, ruc, timbrado,
                fecha_emision, total_exentas, total_iva5, total_iva10,
                total_general, qr_content, raw, creado_en
            FROM facturas WHERE id = %s
        """, (factura_id,))
        r = cur.fetchone()
        if not r:
            return None

        cur.execute("""
            SELECT codigo, codigo_barras, descripcion, cantidad,
                precio_unitario, precio_total, tipo_iva
            FROM items WHERE factura_id = %s
        """, (factura_id,))
        items = [
            {
                "codigo": i[0], "codigo_barras": i[1], "descripcion": i[2],
                "cantidad": float(i[3]), "precio_unitario": float(i[4]),
                "precio_total": float(i[5]), "tipo_iva": i[6],
            }
            for i in cur.fetchall()
        ]
        cur.close()

        return {
            "id": r[0], "numero": r[1], "sucursal": r[2], "vendedor": r[3],
            "ruc": r[4], "timbrado": r[5], "fecha": r[6],
            "total_exentas": float(r[7]), "total_iva5": float(r[8]),
            "total_iva10": float(r[9]), "total_general": float(r[10]),
            "qr_content": r[11], "raw": r[12], "creado_en": str(r[13]),
            "items": items,
        }
    except Exception as e:
        print(f"[db] Error obteniendo factura: {e}")
        return None
    finally:
        conn.close()

def eliminar_factura(factura_id):
    conn = _get_conn()
    if not conn:
        return False
    try:
        cur = conn.cursor()
        cur.execute("DELETE FROM items WHERE factura_id = %s", (factura_id,))
        cur.execute("DELETE FROM facturas WHERE id = %s", (factura_id,))
        conn.commit()
        cur.close()
        print(f"[db] Factura #{factura_id} eliminada OK")
        return True
    except Exception as e:
        print(f"[db] Error eliminando factura: {e}")
        conn.rollback()
        return False
    finally:
        conn.close()

def eliminar_factura_por_numero(numero):
    conn = _get_conn()
    if not conn:
        return False
    try:
        cur = conn.cursor()
        cur.execute("DELETE FROM items WHERE factura_id IN (SELECT id FROM facturas WHERE numero = %s)", (numero,))
        cur.execute("DELETE FROM facturas WHERE numero = %s", (numero,))
        eliminadas = cur.rowcount
        conn.commit()
        cur.close()
        print(f"[db] Factura(s) con numero '{numero}' eliminada(s): {eliminadas}")
        return eliminadas > 0
    except Exception as e:
        print(f"[db] Error eliminando por numero: {e}")
        conn.rollback()
        return False
    finally:
        conn.close()

def limpiar_db():
    conn = _get_conn()
    if not conn:
        return False
    try:
        cur = conn.cursor()
        cur.execute("DELETE FROM items")
        cur.execute("DELETE FROM facturas")
        cur.execute("ALTER SEQUENCE facturas_id_seq RESTART WITH 1")
        cur.execute("ALTER SEQUENCE items_id_seq RESTART WITH 1")
        conn.commit()
        cur.close()
        print("[db] Base limpia OK")
        return True
    except Exception as e:
        print(f"[db] Error limpiando: {e}")
        conn.rollback()
        return False
    finally:
        conn.close()


def guardar_auth(valor):
    """Guarda la sesion de WhatsApp. Devuelve True si fue a Postgres."""
    conn = _get_conn()
    if not conn:
        return False
    try:
        cur = conn.cursor()
        cur.execute("""
            INSERT INTO kv_auth (clave, valor) VALUES ('whatsapp', %s)
            ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor
        """, (valor,))
        conn.commit()
        cur.close()
        print("[db] Auth de WhatsApp guardado en Postgres")
        return True
    except Exception as e:
        _set_error(f"guardando auth: {e}")
        try:
            conn.rollback()
        except Exception:
            pass
        return False
    finally:
        conn.close()


def cargar_auth():
    """Devuelve la sesion de WhatsApp, o None si no hay."""
    conn = _get_conn()
    if not conn:
        return None
    try:
        cur = conn.cursor()
        cur.execute("SELECT valor FROM kv_auth WHERE clave = %s", ("whatsapp",))
        row = cur.fetchone()
        cur.close()
        if row is None:
            ESTADO["error"] = ""
        return row[0] if row else None
    except Exception as e:
        _set_error(f"cargando auth: {e}")
        return None
    finally:
        conn.close()


inicializar_db()
