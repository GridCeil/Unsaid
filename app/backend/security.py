import hashlib
import hmac
from ipaddress import ip_address, ip_network


def proxy_networks(value):
    networks = tuple(ip_network(item.strip()) for item in value.split(',') if item.strip())
    if any(network.prefixlen == 0 for network in networks):
        raise ValueError('Wildcard trusted proxy ranges are forbidden')
    return networks


def normalized_address(value):
    address = ip_address(value)
    return address.ipv4_mapped if getattr(address, 'ipv4_mapped', None) else address


def client_address(request, config):
    peer = normalized_address(request.remote_addr or '')
    hops = config['TRUSTED_PROXY_HOPS']
    if not hops:
        return str(peer)
    networks = config['TRUSTED_PROXY_NETWORKS']
    forwarded = request.headers.get('X-Forwarded-For', '')
    if len(forwarded) > 4096:
        raise ValueError('Forwarding chain too long')
    chain = [normalized_address(part.strip()) for part in forwarded.split(',')]
    chain.append(peer)
    if len(chain) <= hops:
        raise ValueError('Forwarding chain too short')
    for address in chain[-hops:]:
        if not any(address in network for network in networks):
            raise ValueError('Untrusted forwarding proxy')
    return str(chain[-hops-1])


def client_hash(request, config):
    return hmac.new(config['LIMITER_HASH_KEY'].encode(), client_address(request, config).encode(), hashlib.sha256).hexdigest()
