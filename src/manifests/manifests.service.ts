import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

const SAFE_PACKAGE_SELECT = {
  id: true,
  trackingNumber: true,
  courier: true,
  recipientId: true,
  recipientName: true,
  asrama: true,
  wilayah: true,
  daerah: true,
  room: true,
  type: true,
  status: true,
  dateReceived: true,
  kondisi: true,
  rackLocation: true,
  receiverName: true,
  receiverTime: true,
  created_at: true,
  updated_at: true,
};

@Injectable()
export class ManifestsService {
  constructor(private prisma: PrismaService) {}

  async findAll(actor?: { role?: string; wilayah?: string | null }) {
    const isKeamanan = actor?.role === 'keamanan';
    const securityWilayah = isKeamanan ? actor?.wilayah || '__NONE__' : undefined;

    const where = isKeamanan
      ? {
          OR: [
            { packageRef: { wilayah: securityWilayah } },
            { packages: { some: { wilayah: securityWilayah } } },
          ],
        }
      : {};

    return this.prisma.manifest.findMany({
      where,
      take: 150,
      include: {
        packageRef: {
          select: SAFE_PACKAGE_SELECT,
        },
        packages: {
          where: isKeamanan ? { wilayah: securityWilayah } : undefined,
          select: SAFE_PACKAGE_SELECT,
        },
      },
      orderBy: { created_at: 'desc' },
    });
  }

  async create(data: {
    packageId?: string;
    packageIds?: string[];
    notes?: string;
    rackLocation?: string;
    status?: string;
  }) {
    const manifestId = `MNF-${Date.now().toString().slice(-6)}`;

    // Create manifest
    const manifest = await this.prisma.manifest.create({
      data: {
        id: manifestId,
        packageId: data.packageId || null,
        status: data.status || 'diterima_petugas',
        rackLocation: data.rackLocation || 'Pos Paket',
        notes: data.notes || null,
      },
    });

    // If multiple package IDs are provided, link them
    if (data.packageIds && data.packageIds.length > 0) {
      await this.prisma.package.updateMany({
        where: { id: { in: data.packageIds } },
        data: { manifestId: manifest.id },
      });
    }

    return this.prisma.manifest.findUnique({
      where: { id: manifest.id },
      include: {
        packageRef: { select: SAFE_PACKAGE_SELECT },
        packages: { select: SAFE_PACKAGE_SELECT },
      },
    });
  }
}
