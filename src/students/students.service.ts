import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateStudentDto } from './dto/create-student.dto';
import { UpdateStudentDto } from './dto/update-student.dto';
import { invalidateAnalyticsCache } from '../analytics/analytics.service';

@Injectable()
export class StudentsService {
  constructor(private prisma: PrismaService) {}

  async findAll(search?: string) {
    const where: any = {};
    if (search && search.trim() !== '') {
      const s = search.trim();
      where.OR = [
        { niup: { contains: s, mode: 'insensitive' } },
        { nama_lengkap: { contains: s, mode: 'insensitive' } },
        { wilayah: { contains: s, mode: 'insensitive' } },
        { daerah: { contains: s, mode: 'insensitive' } },
      ];
    }
    return this.prisma.student.findMany({
      where,
      take: 500,
      orderBy: { nama_lengkap: 'asc' },
    });
  }

  async findOne(niup: string) {
    const student = await this.prisma.student.findUnique({
      where: { niup },
    });
    if (!student) {
      throw new NotFoundException(`Santri dengan NIUP '${niup}' tidak ditemukan`);
    }
    return student;
  }

  async create(dto: CreateStudentDto) {
    const cleanNiup = String(dto.niup).trim();
    const res = await this.prisma.student.upsert({
      where: { niup: cleanNiup },
      update: {
        nama_lengkap: String(dto.nama_lengkap).trim(),
        jenis_kelamin: dto.jenis_kelamin || 'Laki-laki',
        daerah: dto.daerah ? String(dto.daerah).trim() : 'Pusat',
        wilayah: dto.wilayah ? String(dto.wilayah).trim() : 'Pusat',
      },
      create: {
        niup: cleanNiup,
        nama_lengkap: String(dto.nama_lengkap).trim(),
        jenis_kelamin: dto.jenis_kelamin || 'Laki-laki',
        daerah: dto.daerah ? String(dto.daerah).trim() : 'Pusat',
        wilayah: dto.wilayah ? String(dto.wilayah).trim() : 'Pusat',
      },
    });
    invalidateAnalyticsCache();
    return res;
  }

  async update(niup: string, dto: UpdateStudentDto) {
    await this.findOne(niup);
    return this.prisma.student.update({
      where: { niup },
      data: {
        nama_lengkap: dto.nama_lengkap,
        jenis_kelamin: dto.jenis_kelamin,
        daerah: dto.daerah,
        wilayah: dto.wilayah,
      },
    });
  }

  async bulkUpsert(students: CreateStudentDto[]) {
    const validStudents = students.filter((s) => s.niup && s.nama_lengkap);
    const CHUNK_SIZE = 25;
    let processed = 0;

    for (let i = 0; i < validStudents.length; i += CHUNK_SIZE) {
      const chunk = validStudents.slice(i, i + CHUNK_SIZE);
      await this.prisma.$transaction(
        chunk.map((s) =>
          this.prisma.student.upsert({
            where: { niup: String(s.niup).trim() },
            update: {
              nama_lengkap: String(s.nama_lengkap).trim(),
              jenis_kelamin: s.jenis_kelamin || 'Laki-laki',
              wilayah: s.wilayah ? String(s.wilayah).trim() : 'Pusat',
              daerah: s.daerah ? String(s.daerah).trim() : 'Pusat',
            },
            create: {
              niup: String(s.niup).trim(),
              nama_lengkap: String(s.nama_lengkap).trim(),
              jenis_kelamin: s.jenis_kelamin || 'Laki-laki',
              wilayah: s.wilayah ? String(s.wilayah).trim() : 'Pusat',
              daerah: s.daerah ? String(s.daerah).trim() : 'Pusat',
            },
          }),
        ),
      );
      processed += chunk.length;
    }

    invalidateAnalyticsCache();
    return { success: true, count: processed };
  }

  async remove(niup: string) {
    await this.findOne(niup);
    await this.prisma.student.delete({
      where: { niup },
    });
    invalidateAnalyticsCache();
    return { success: true, message: `Santri dengan NIUP '${niup}' berhasil dihapus` };
  }
}
